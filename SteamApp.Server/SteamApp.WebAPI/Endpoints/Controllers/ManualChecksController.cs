using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using SteamApp.Application.Abstractions.Persistence;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Application.Common.Exceptions;
using SteamApp.Application.Common.Results;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Contracts.Pagination;
using SteamApp.Infrastructure.ExternalServices.ManualChecks;
using SteamApp.Infrastructure.Persistence;
using SteamApp.WebAPI.Security;

namespace SteamApp.WebAPI.Endpoints.Controllers;

[ApiController]
[Route("api/manual-checks")]
[Authorize(Policy = SecurityPolicies.ApiUser)]
[EnableRateLimiting(SecurityPolicies.ApiRateLimit)]
public sealed class ManualChecksController(
    IManualCheckDataService dataService,
    IManualCheckQueue queue,
    ILogger<ManualChecksController> logger,
    IAutomationAccessService? automationAccessService = null) : ControllerBase
{
    [HttpPost("opens/{feature}")]
    public async Task<IActionResult> RecordOpen(
        string feature, [FromServices] ApplicationDbContext db, CancellationToken cancellationToken)
    {
        if (feature is not ("batch" or "selection"))
        {
            return BadRequest();
        }
        var day = DateOnly.FromDateTime(DateTime.UtcNow);
        var batch = feature == "batch" ? 1 : 0;
        var selection = 1 - batch;
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE [DailyFeatureCounts] WITH (UPDLOCK, SERIALIZABLE)
            SET [BatchOpens] = [BatchOpens] + {batch}, [SelectionOpens] = [SelectionOpens] + {selection}
            WHERE [Day] = {day};
            IF @@ROWCOUNT = 0
                INSERT INTO [DailyFeatureCounts] ([Day], [BatchOpens], [SelectionOpens]) VALUES ({day}, {batch}, {selection});
            """, cancellationToken);
        return NoContent();
    }

    [HttpGet("pending/{id:long}")]
    public async Task<IActionResult> Pending(long id, bool isQueue, CancellationToken cancellationToken)
    {
        if (User.GetUserId() is not { } userId || (isQueue && !User.IsInRole(SecurityPolicies.AdminRole)))
        {
            return Forbid();
        }
        return Ok(await dataService.PendingAsync(userId, id, isQueue, cancellationToken));
    }

    [HttpDelete("pending/{id:long}/{listId:long}/{productId:long}")]
    public async Task<IActionResult> Requeue(long id, long listId, long productId, bool isQueue, CancellationToken cancellationToken)
    {
        if (User.GetUserId() is not { } userId || (isQueue && !User.IsInRole(SecurityPolicies.AdminRole)))
        {
            return Forbid();
        }
        if (!await dataService.RequeueAsync(userId, id, isQueue, listId, productId, cancellationToken))
        {
            return Conflict("This product is no longer skipped in an active run.");
        }
        return NoContent();
    }

    [HttpPost("pending/{id:long}/{listId:long}/{productId:long}")]
    public async Task<IActionResult> Skip(long id, long listId, long productId, bool isQueue, bool persistent, CancellationToken cancellationToken)
    {
        if (User.GetUserId() is not { } userId || (isQueue && !User.IsInRole(SecurityPolicies.AdminRole)))
        {
            return Forbid();
        }
        if (!await dataService.SkipAsync(userId, id, isQueue, listId, productId, persistent, cancellationToken))
        {
            return Conflict("This product is no longer pending.");
        }
        return NoContent();
    }

    [HttpGet("exclusions/{listId:long}")]
    public async Task<IActionResult> Exclusions(long listId, CancellationToken cancellationToken)
    {
        if (User.GetUserId() is not { } userId)
        {
            return Unauthorized();
        }
        return Ok(await dataService.ExclusionsAsync(userId, listId, cancellationToken));
    }

    [HttpDelete("exclusions/{listId:long}/{productId:long}")]
    public async Task<IActionResult> Restore(long listId, long productId, CancellationToken cancellationToken)
    {
        if (User.GetUserId() is not { } userId)
        {
            return Unauthorized();
        }
        await dataService.RestoreAsync(userId, listId, productId, cancellationToken);
        return NoContent();
    }

    [HttpGet("listing-url")]
    [EnableRateLimiting(SecurityPolicies.ExpensiveApiRateLimit)]
    public async Task<IActionResult> ResolveListingUrl(
        [FromQuery] string url,
        [FromServices] SteamManualCheckListingSource listingSource,
        CancellationToken cancellationToken)
    {
        var result = await listingSource.ResolveListingUrlAsync(url, cancellationToken);
        return result.Match<IActionResult>(
            resolvedUrl => Content(resolvedUrl, "text/plain"),
            error => Problem(title: error.Description, statusCode: error.Type switch
            {
                ErrorType.Validation => StatusCodes.Status400BadRequest,
                ErrorType.NotFound => StatusCodes.Status404NotFound,
                _ => StatusCodes.Status503ServiceUnavailable
            }));
    }

    [Authorize(Policy = SecurityPolicies.AdminOnly)]
    [HttpGet("condition-operators")]
    public async Task<IActionResult> GetConditionOperators(CancellationToken cancellationToken = default)
    {
        return Ok(await dataService.GetConditionOperatorsAsync(cancellationToken));
    }

    [HttpGet("presets")]
    public async Task<IActionResult> GetPresets(
        [FromQuery] long? gameId,
        [FromQuery] long? gameUrlId = null,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            if (gameUrlId.HasValue &&
                !await dataService.UserOwnsGameUrlAsync(userId, gameUrlId.Value, cancellationToken))
            {
                return NotFound();
            }

            var presets = await dataService.GetPresetsAsync(userId, gameId, gameUrlId, cancellationToken);
            if (!User.IsInRole(SecurityPolicies.AdminRole))
            {
                presets = presets.Where(preset => preset.Scope == "global" &&
                    (gameUrlId.HasValue ? preset.GameUrlIds.Contains(gameUrlId.Value) : preset.GameUrlIds.Count > 0)).ToList();
                foreach (var preset in presets)
                {
                    preset.Criteria = [];
                    preset.CanEdit = false;
                    preset.CanClone = false;
                }
            }
            return Ok(presets);
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check preset lookup failed for game {GameId}.", gameId);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [Authorize(Policy = SecurityPolicies.AdminOnly)]
    [HttpPost("presets")]
    public async Task<IActionResult> CreatePreset(
        [FromBody] ManualCheckPresetWriteDto input,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            if (!await dataService.UserOwnsGameAsync(userId, input.GameId, cancellationToken))
            {
                return NotFound();
            }

            var preset = await dataService.CreatePresetAsync(userId, input, cancellationToken);
            return CreatedAtAction(nameof(GetPresets), new { gameId = preset.GameId }, preset);
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check preset creation failed for game {GameId}.", input.GameId);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [Authorize(Policy = SecurityPolicies.AdminOnly)]
    [HttpPut("presets/{id:long}")]
    public async Task<IActionResult> UpdatePreset(
        long id,
        [FromBody] ManualCheckPresetWriteDto input,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            if (!await dataService.UserOwnsPresetAsync(userId, id, cancellationToken) ||
                !await dataService.UserOwnsGameAsync(userId, input.GameId, cancellationToken))
            {
                return NotFound();
            }

            return Ok(await dataService.UpdatePresetAsync(userId, id, input, cancellationToken));
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check preset {PresetId} update failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [Authorize(Policy = SecurityPolicies.AdminOnly)]
    [HttpDelete("presets/{id:long}")]
    public async Task<IActionResult> DeletePreset(
        long id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            if (!await dataService.UserOwnsPresetAsync(userId, id, cancellationToken))
            {
                return NotFound();
            }

            await dataService.DeletePresetAsync(userId, id, cancellationToken);
            return NoContent();
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check preset {PresetId} deletion failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [Authorize(Policy = SecurityPolicies.AdminOnly)]
    [HttpPost("presets/{id:long}/clone")]
    public async Task<IActionResult> ClonePreset(long id, CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            var preset = await dataService.ClonePresetAsync(userId, id, cancellationToken);
            return CreatedAtAction(nameof(GetPresets), new { gameId = preset.GameId }, preset);
        }
        catch (ManualCheckRequestException exception)
        {
            return Problem(statusCode: exception.StatusCode, title: "Manual check request failed", detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [HttpGet("combinations")]
    public async Task<IActionResult> GetCombinations([FromQuery] long gameId, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }
        return Ok(await dataService.GetCombinationsAsync(userId, gameId, cancellationToken));
    }

    [HttpPost("combinations")]
    public async Task<IActionResult> SaveCombination([FromBody] ManualCheckCombinationDto input, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }
        try
        {
            return Ok(await dataService.SaveCombinationAsync(userId, input, cancellationToken));
        }
        catch (ManualCheckRequestException exception)
        {
            return Problem(statusCode: exception.StatusCode, title: "Unable to save combination", detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [HttpPost("runs")]
    [EnableRateLimiting(SecurityPolicies.ExpensiveApiRateLimit)]
    public async Task<IActionResult> CreateRun(
        [FromBody] ManualCheckRunRequestDto input,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            await EnsureAutomationAccessAsync(cancellationToken);
            var combination = input.PresetCombination;
            if (!User.IsInRole(SecurityPolicies.AdminRole) &&
                (input.PrivateTemplate is not null || input.BypassCache ||
                (combination is not null && (combination.ListingLimit != ManualCheckDefaults.ListingLimit ||
                    combination.PriceRange is not null || combination.CooldownMinutes.HasValue || combination.CooldownSeconds.HasValue))))
            {
                return Problem(statusCode: StatusCodes.Status403Forbidden, title: "Choose existing presets without overrides.");
            }
            if (!User.IsInRole(SecurityPolicies.AdminRole))
            {
                if (!await dataService.UserOwnsGameUrlAsync(userId, input.GameUrlId, cancellationToken))
                {
                    return NotFound();
                }

                var choices = await dataService.GetPresetsAsync(userId, null, input.GameUrlId, cancellationToken);
                var allowed = choices.Where(x => x.Scope == "global" && x.CanRun && x.GameUrlIds.Contains(input.GameUrlId))
                    .Select(x => x.Id).ToHashSet();
                if (input.PresetId is long id && !allowed.Contains(id) ||
                    combination?.Terms.Any(term => !allowed.Contains(term.PresetId)) == true)
                {
                    return Problem(statusCode: StatusCodes.Status409Conflict, title: "Choose an assigned preset for this Product List.");
                }
            }

            ManualCheckRunSummaryDto run;
            if (input.FavoritesOnly || input.PrivateTemplate is not null || input.CheckExcludedOnce || input.ListingLimit.HasValue || input.SavedCombinationId.HasValue)
            {
                if (input.FavoritesOnly && input.ProductIds is not null)
                {
                    return Problem(statusCode: 400, title: "Choose favorites or an explicit product selection.");
                }
                var ids = input.FavoritesOnly
                    ? await dataService.GetFavoriteProductIdsAsync(userId, input.GameUrlId, cancellationToken)
                    : input.ProductIds;
                var setup = await dataService.PrepareRunSetupAsync(
                    userId, input.GameUrlId, input.PresetId, input.PresetCombination,
                    input.PrivateTemplate, input.BypassCache, ids, cancellationToken);
                if (input.ListingLimit is int listingLimit)
                {
                    setup.ListingLimit = listingLimit;
                }
                setup.SavedCombinationId = input.SavedCombinationId;
                setup.FavoritesOnly = input.FavoritesOnly;
                if (input.CheckExcludedOnce && input.ProductIds is { Count: > 0 })
                {
                    setup.CheckOnceIds = input.ProductIds;
                }
                run = await dataService.CreateManualRunFromSetupAsync(setup, cancellationToken);
            }
            else
            {
                run = await dataService.CreateRunAsync(
                    userId, input.GameUrlId, input.PresetId, input.PresetCombination,
                    input.BypassCache, input.ProductIds, cancellationToken);
            }
            await queue.EnqueueAsync(run.Id, cancellationToken);
            return AcceptedAtAction(nameof(GetRun), new { id = run.Id }, new ManualCheckRunAcceptedDto
            {
                RunId = run.Id,
                Run = VisibleRun(run)
            });
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(
                exception,
                "Manual-check run creation failed for source {GameUrlId} and preset {PresetId}.",
                input.GameUrlId,
                input.PresetId);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
        catch (AutomationAccessException exception)
        {
            return AutomationProblem(exception);
        }
    }

    [HttpGet("runs")]
    public async Task<IActionResult> GetRuns(
        [FromQuery] long? gameId,
        [FromQuery] int take = 100,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            var runs = await dataService.GetRunsAsync(userId, gameId, take, cancellationToken);
            foreach (var run in runs)
            {
                VisibleRun(run);
            }
            return Ok(runs);
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check history lookup failed for game {GameId}.", gameId);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [HttpGet("runs/history")]
    public async Task<IActionResult> GetRunHistory(
        [FromQuery] ManualCheckHistoryPageQuery request,
        CancellationToken cancellationToken = default)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        if (request.FromUtc >= request.ToUtcExclusive)
        {
            return Problem(statusCode: StatusCodes.Status400BadRequest, title: "Invalid history date range",
                detail: "The start date must be before the exclusive end date.");
        }

        var page = await dataService.GetRunHistoryAsync(userId, request, cancellationToken);
        foreach (var run in page.Items)
        {
            VisibleRun(run);
        }
        return Ok(page);
    }

    [HttpGet("runs/{id:long}")]
    public async Task<IActionResult> GetRun(
        long id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var userId = User.GetUserId();
            if (userId is null)
            {
                return Unauthorized();
            }

            if (!await dataService.UserOwnsRunAsync(userId, id, cancellationToken))
            {
                return NotFound();
            }

            var run = await dataService.GetRunAsync(id, cancellationToken);
            return run is null ? NotFound() : Ok(VisibleRun(run));
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check run {RunId} lookup failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [HttpPost("runs/{id:long}/cancel")]
    public async Task<IActionResult> CancelRun(
        long id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await EnsureStandaloneRunAsync(id, cancellationToken);
            var run = await dataService.CancelAsync(id, cancellationToken);
            queue.TryCancel(id);
            logger.LogInformation(
                "Manual-check run {RunId} was canceled at {CheckedProducts}/{TotalProducts} products.",
                id,
                run.CheckedProducts,
                run.TotalProducts);
            return Ok(VisibleRun(run));
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check run {RunId} cancellation failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
    }

    [HttpPost("runs/{id:long}/pause")]
    public async Task<IActionResult> PauseRun(
        long id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await EnsureStandaloneRunAsync(id, cancellationToken);
            var run = await dataService.PauseAsync(id, cancellationToken);
            queue.TryPause(id);
            logger.LogInformation(
                "Manual-check run {RunId} pause requested at {CheckedProducts}/{TotalProducts} products.",
                id,
                run.CheckedProducts,
                run.TotalProducts);
            return Ok(VisibleRun(run));
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check run {RunId} pause failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
        catch (AutomationAccessException exception)
        {
            return AutomationProblem(exception);
        }
    }

    [HttpPost("runs/{id:long}/continue")]
    [EnableRateLimiting(SecurityPolicies.ExpensiveApiRateLimit)]
    public async Task<IActionResult> ContinueRun(
        long id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await EnsureStandaloneRunAsync(id, cancellationToken);
            await EnsureAutomationAccessAsync(cancellationToken);
            var run = await dataService.ContinueAsync(id, User.IsInRole(SecurityPolicies.AdminRole), cancellationToken);
            try
            {
                await queue.EnqueueAsync(run.Id, cancellationToken);
            }
            catch
            {
                await dataService.PauseAsync(id, CancellationToken.None);
                queue.TryPause(id);
                throw;
            }

            return AcceptedAtAction(nameof(GetRun), new { id = run.Id }, new ManualCheckRunAcceptedDto
            {
                RunId = run.Id,
                Run = VisibleRun(run)
            });
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check run {RunId} continuation failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
        catch (AutomationAccessException exception)
        {
            return AutomationProblem(exception);
        }
    }

    [HttpPut("runs/{id:long}/listing-limit")]
    public async Task<IActionResult> UpdateListingLimit(
        long id,
        [FromBody] ManualCheckListingLimitUpdateDto input,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await EnsureStandaloneRunAsync(id, cancellationToken);
            await EnsureAutomationAccessAsync(cancellationToken);
            return Ok(VisibleRun(await dataService.UpdateListingLimitAsync(id, input.ListingLimit, cancellationToken)));
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check run {RunId} listing limit update failed.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
        catch (AutomationAccessException exception)
        {
            return AutomationProblem(exception);
        }
    }

    [HttpPost("runs/{id:long}/rerun")]
    [EnableRateLimiting(SecurityPolicies.ExpensiveApiRateLimit)]
    public async Task<IActionResult> Rerun(
        long id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await EnsureStandaloneRunAsync(id, cancellationToken);
            await EnsureAutomationAccessAsync(cancellationToken);
            var run = await dataService.RerunAsync(id, User.IsInRole(SecurityPolicies.AdminRole), cancellationToken);
            await queue.EnqueueAsync(run.Id, cancellationToken);
            return AcceptedAtAction(nameof(GetRun), new { id = run.Id }, new ManualCheckRunAcceptedDto
            {
                RunId = run.Id,
                Run = VisibleRun(run)
            });
        }
        catch (ManualCheckRequestException exception)
        {
            logger.LogWarning(exception, "Manual-check rerun failed for historical run {RunId}.", id);
            return Problem(
                statusCode: exception.StatusCode,
                title: "Manual check request failed",
                detail: User.IsInRole(SecurityPolicies.AdminRole) ? exception.Message : "The manual check request could not be completed.");
        }
        catch (AutomationAccessException exception)
        {
            return AutomationProblem(exception);
        }
    }

    private async Task EnsureStandaloneRunAsync(long id, CancellationToken cancellationToken)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            throw new ManualCheckRequestException(StatusCodes.Status401Unauthorized, "A signed-in user is required.");
        }
        if (!await dataService.UserOwnsRunAsync(userId, id, cancellationToken))
        {
            throw new ManualCheckRequestException(StatusCodes.Status404NotFound, "Run was not found.");
        }
        if (await dataService.IsQueueOwnedRunAsync(id, cancellationToken))
        {
            throw new ManualCheckRequestException(
                StatusCodes.Status409Conflict,
                "Queue-owned checks must be managed from their automatic queue run.");
        }
    }

    private async Task EnsureAutomationAccessAsync(CancellationToken cancellationToken)
    {
        var userId = User.GetUserId()
            ?? throw new AutomationAccessException(StatusCodes.Status401Unauthorized, "A signed-in user is required.");
        if (automationAccessService is not null)
        {
            await automationAccessService.EnsureCanExecuteAsync(userId, cancellationToken);
        }
    }

    private ManualCheckRunSummaryDto VisibleRun(ManualCheckRunSummaryDto run)
    {
        if (User.IsInRole(SecurityPolicies.AdminRole))
        {
            return run;
        }

        run.CorrelationId = string.Empty;
        if (run.ErrorText is not null)
        {
            run.ErrorText = "The check stopped before completion.";
        }
        if (run.Status is SteamApp.Contracts.Enums.ManualCheckRunStatusEnum.Failed or
            SteamApp.Contracts.Enums.ManualCheckRunStatusEnum.CompletedWithErrors)
        {
            run.ErrorText = "One or more products could not be checked.";
        }
        if (run is ManualCheckRunDetailDto detail)
        {
            detail.Setup.Criteria = [];
            detail.Setup.BypassCache = false;
            foreach (var trace in detail.Results.ProductTraces)
            {
                trace.SteamApiResultJson = null;
                trace.DurationMilliseconds = null;
                trace.CheckedAssets = trace.CheckedAssets.Select(asset => new ManualCheckAssetCheckDto
                {
                    MarketName = asset.MarketName,
                    PriceMinorUnits = asset.PriceMinorUnits,
                    PriceCurrencyCode = asset.PriceCurrencyCode,
                    PriceRangeMatched = asset.PriceRangeMatched,
                    Matched = asset.Matched,
                    Descriptions = VisibleAttributes(asset.Descriptions)
                }).ToList();
            }
            foreach (var match in detail.Results.Matches)
            {
                match.MatchedAssets = match.MatchedAssets.Select(asset => new ManualCheckAssetMatchDto
                {
                    MarketName = asset.MarketName,
                    PriceMinorUnits = asset.PriceMinorUnits,
                    PriceCurrencyCode = asset.PriceCurrencyCode,
                    PriceRangeMatched = asset.PriceRangeMatched,
                    Descriptions = VisibleAttributes(asset.Descriptions)
                }).ToList();
            }
            foreach (var error in detail.Results.Errors)
            {
                error.Error = "The product could not be checked.";
                error.ErrorType = null;
                error.HttpStatusCode = null;
            }
        }
        return run;
    }

    private static List<ManualCheckDescriptionMatchDto> VisibleAttributes(List<ManualCheckDescriptionMatchDto> descriptions)
    {
        return descriptions.Select(description => new ManualCheckDescriptionMatchDto
        {
            Name = description.Name,
            Value = description.Value,
            MatchesRule = description.MatchedCriterionIndexes.Count > 0
        }).ToList();
    }

    private IActionResult AutomationProblem(AutomationAccessException exception)
    {
        if (exception.RetryAtUtc.HasValue)
        {
            var seconds = Math.Max(1, (int)Math.Ceiling((exception.RetryAtUtc.Value - DateTime.UtcNow).TotalSeconds));
            Response.Headers.RetryAfter = seconds.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        var problem = new ProblemDetails
        {
            Status = exception.StatusCode,
            Title = "Automated execution unavailable",
            Detail = exception.Message
        };
        if (exception.RetryAtUtc.HasValue)
        {
            problem.Extensions["nextAllowanceAtUtc"] = exception.RetryAtUtc.Value;
        }
        return StatusCode(exception.StatusCode, problem);
    }
}
