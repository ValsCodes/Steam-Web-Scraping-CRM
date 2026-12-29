using Microsoft.EntityFrameworkCore;
using SteamApp.Infrastructure.Persistence;
using SteamApp.Application.Abstractions.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using SteamApp.Contracts.Automation;
using SteamApp.Contracts.AutomaticQueue;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Application.Common.Exceptions;
using SteamApp.WebAPI.Security;

namespace SteamApp.WebAPI.Endpoints.Controllers;

[ApiController]
[Route("api/admin")]
[Authorize(Policy = SecurityPolicies.AdminOnly)]
[EnableRateLimiting(SecurityPolicies.ApiRateLimit)]
public sealed class AdminAutomationController(
    IAutomationAccessService automationAccessService,
    IManualCheckDataService manualCheckDataService,
    IAutomaticQueueDataService automaticQueueDataService) : ControllerBase
{
    [HttpGet("statistics")]
    public async Task<IActionResult> Statistics([FromServices] ApplicationDbContext db, CancellationToken cancellationToken)
    {
        var now = DateTime.UtcNow;
        var counts = await db.ManualCheckRuns.GroupBy(x => 1).Select(group => new
        {
            Runs = group.Count(),
            Checks = group.Sum(x => (long)x.CheckedProducts - x.SkippedProducts),
            Failures = group.Sum(x => (long)x.FailedProducts),
            Skipped = group.Sum(x => (long)x.SkippedProducts),
            FailedRuns = group.Count(x => x.Status == SteamApp.Domain.Enums.ManualCheckRunStatusEnum.Failed)
        }).SingleOrDefaultAsync(cancellationToken);
        var seconds = await db.AutomationUsageIntervals
            .SumAsync(x => (long)EF.Functions.DateDiffSecond(x.StartedAtUtc, x.EndedAtUtc ?? now), cancellationToken);
        return Ok(new
        {
            Counts = counts,
            ActiveSeconds = seconds,
            QueueRuns = await db.AutomaticQueueRuns.CountAsync(cancellationToken),
            Features = await db.DailyFeatureCounts.OrderByDescending(x => x.Day).Take(30).ToListAsync(cancellationToken)
        });
    }

    [HttpGet("automation-policy")]
    public async Task<IActionResult> GetPolicy(CancellationToken cancellationToken) =>
        Ok(await automationAccessService.GetPolicyAsync(cancellationToken));

    [HttpPut("automation-policy")]
    public async Task<IActionResult> UpdatePolicy(
        [FromBody] AutomationPolicyUpdateDto input,
        CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return Ok(await automationAccessService.UpdatePolicyAsync(userId, input, cancellationToken));
        }
        catch (AutomationAccessException exception)
        {
            return Problem(statusCode: exception.StatusCode, title: "Automation policy update failed", detail: exception.Message);
        }
    }

    [HttpPost("automation-policy/reset-usage")]
    public async Task<IActionResult> ResetUsage(CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        return userId is null
            ? Unauthorized()
            : Ok(await automationAccessService.ResetUsageAsync(userId, cancellationToken));
    }

    [HttpGet("automation-usage")]
    public async Task<IActionResult> GetUsage(CancellationToken cancellationToken) =>
        Ok(await automationAccessService.GetAllUsageAsync(cancellationToken));

    [HttpGet("manual-check-presets/usage/{gameId:long}")]
    public async Task<IActionResult> PresetUsage(
        long gameId, [FromServices] ApplicationDbContext db, CancellationToken cancellationToken)
    {
        var cutoff = DateTime.UtcNow.AddDays(-30);
        var usage = await db.ManualCheckPresets.AsNoTracking()
            .Where(x => x.GameId == gameId && x.UserId == null)
            .Select(x => x.Id)
            .ToDictionaryAsync(id => id, _ => (Count: 0, Last: (DateTime?)null), cancellationToken);

        var runs = db.ManualCheckRuns.AsNoTracking()
            .Where(x => x.GameId == gameId && x.StartedAtUtc.HasValue && x.AutomaticQueueRunBlock == null)
            .Select(x => new
            {
                x.ManualCheckPresetId,
                Started = x.StartedAtUtc!.Value,
                Terms = x.ManualCheckPresetId == null ? x.SetupJson : null
            });

        await foreach (var run in runs.AsAsyncEnumerable().WithCancellation(cancellationToken))
        {
            var ids = run.ManualCheckPresetId is long single
                ? new[] { single }
                : Newtonsoft.Json.JsonConvert.DeserializeObject<ManualCheckSetupDto>(run.Terms!)?
                    .PresetCombination?.Terms.Select(term => term.PresetId).Distinct().ToArray() ?? [];
            foreach (var id in ids)
            {
                if (usage.TryGetValue(id, out var current))
                {
                    var last = current.Last is null || run.Started > current.Last ? run.Started : current.Last;
                    usage[id] = (current.Count + (run.Started >= cutoff ? 1 : 0), last);
                }
            }
        }

        return Ok(usage.Select(entry => new
        {
            PresetId = entry.Key,
            Runs = entry.Value.Count,
            LastUsed = entry.Value.Last
        }).ToArray());
    }

    [HttpPost("manual-check-presets")]
    public async Task<IActionResult> CreateGlobalPreset(
        [FromBody] ManualCheckPresetWriteDto input,
        CancellationToken cancellationToken) =>
        await HandleTemplateMutationAsync(async userId =>
        {
            var result = await manualCheckDataService.CreateGlobalPresetAsync(userId, input, cancellationToken);
            return Created($"/api/manual-checks/presets/{result.Id}", result);
        });

    [HttpPut("manual-check-presets/lists/{gameUrlId:long}")]
    public Task<IActionResult> AssignGlobalPresets(long gameUrlId, [FromBody] long[] presetIds, CancellationToken cancellationToken) =>
        HandleTemplateMutationAsync(async userId =>
        {
            await manualCheckDataService.AssignGlobalPresetsAsync(userId, gameUrlId, presetIds, cancellationToken);
            return NoContent();
        });

    [HttpPut("manual-check-presets/{id:long}")]
    public async Task<IActionResult> UpdateGlobalPreset(
        long id,
        [FromBody] ManualCheckPresetWriteDto input,
        CancellationToken cancellationToken) =>
        await HandleTemplateMutationAsync(async userId =>
            Ok(await manualCheckDataService.UpdateGlobalPresetAsync(userId, id, input, cancellationToken)));

    [HttpDelete("manual-check-presets/{id:long}")]
    public async Task<IActionResult> DeleteGlobalPreset(long id, CancellationToken cancellationToken) =>
        await HandleTemplateMutationAsync(async _ =>
        {
            await manualCheckDataService.DeleteGlobalPresetAsync(id, cancellationToken);
            return NoContent();
        });

    [HttpPost("automatic-queue-templates")]
    public async Task<IActionResult> CreateGlobalQueueTemplate(
        [FromBody] AutomaticQueueWriteDto input,
        CancellationToken cancellationToken) =>
        await HandleTemplateMutationAsync(async userId =>
        {
            var result = await automaticQueueDataService.CreateGlobalDefinitionAsync(userId, input, cancellationToken);
            return Created($"/api/automatic-check-queues/{result.Id}", result);
        });

    [HttpPut("automatic-queue-templates/{id:long}")]
    public async Task<IActionResult> UpdateGlobalQueueTemplate(
        long id,
        [FromBody] AutomaticQueueWriteDto input,
        CancellationToken cancellationToken) =>
        await HandleTemplateMutationAsync(async userId =>
            Ok(await automaticQueueDataService.UpdateGlobalDefinitionAsync(id, userId, input, cancellationToken)));

    [HttpDelete("automatic-queue-templates/{id:long}")]
    public async Task<IActionResult> DeleteGlobalQueueTemplate(long id, CancellationToken cancellationToken) =>
        await HandleTemplateMutationAsync(async _ =>
        {
            await automaticQueueDataService.DeleteGlobalDefinitionAsync(id, cancellationToken);
            return NoContent();
        });

    private async Task<IActionResult> HandleTemplateMutationAsync(Func<string, Task<IActionResult>> action)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        try
        {
            return await action(userId);
        }
        catch (ManualCheckRequestException exception)
        {
            return Problem(statusCode: exception.StatusCode, title: "Global preset update failed", detail: exception.Message);
        }
        catch (AutomaticQueueRequestException exception)
        {
            return Problem(statusCode: exception.StatusCode, title: "Global queue template update failed", detail: exception.Message);
        }
    }
}
