using SteamApp.Application.Abstractions.Persistence;
using Wire = SteamApp.Contracts.Enums;
using SteamApp.Infrastructure.Messaging.Handlers.Scraping;
using SteamApp.Application.Features.Scraping;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using SteamApp.Application.Caching;
using SteamApp.Contracts.ScrapeHistory;
using SteamApp.Application.DTOs.ScrapeHistory;
using SteamApp.Domain.Entities;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Application.Abstractions.Messaging;
using SteamApp.Contracts.Events.Scraping;
using SteamApp.Infrastructure.Messaging.RabbitMq.Options;
using SteamApp.WebAPI.Scraping;
using SteamApp.WebAPI.Security;

namespace SteamApp.WebAPI.Endpoints.Controllers;

[ApiController]
[Route("steam")]
[Authorize(Policy = SecurityPolicies.ApiUser)]
[EnableRateLimiting(SecurityPolicies.ExpensiveApiRateLimit)]
public class SteamController(
    ILogger<SteamController> logger,
    IScrapeHistoryDataService scrapeHistoryData,
    IScrapeExecutionService scrapeExecution,
    IMessagePublisher messagePublisher,
    IOptions<RabbitMqOptions> rabbitMqOptions,
    IMemoryCache cache) : ControllerBase
{
    private readonly RabbitMqOptions rabbitMq = rabbitMqOptions.Value;

    [HttpGet("scrape-page/gameUrl/{gamerUrlId}/page/{page}")]
    public async Task<IActionResult> ScrapePageAsync(long gamerUrlId, short page)
    {

        return await RunScrapeEndpointAsync(
            gamerUrlId,
            page,
            ScrapeOperation.ScrapePageEndpoint,
            ScrapeOperation.WebScrapeType,
            validatePage: true);
    }

    [HttpGet("scrape-public-api/gameUrl/{gameUrlId}/page/{page}")]
    public async Task<IActionResult> ScrapeFromPublicApi(long gameUrlId, short page)
    {
        return await RunScrapeEndpointAsync(
            gameUrlId,
            page,
            ScrapeOperation.ScrapePublicApiEndpoint,
            ScrapeOperation.PublicApiScrapeType);
    }

    [HttpGet("scrape-pixels/gameUrl/{gameUrlId}/page/{page}")]
    public async Task<IActionResult> ScrapeForPixelsAsync(long gameUrlId, short page)
    {
        return await  RunScrapeEndpointAsync(
            gameUrlId,
            page,
            ScrapeOperation.ScrapePixelsEndpoint,
            ScrapeOperation.PixelScrapeType);
    }

    [HttpPost("scrape-jobs/scrape-page/gameUrl/{gameUrlId}/page/{page}")]
    public async Task<IActionResult> QueueScrapePageAsync(
        long gameUrlId,
        short page,
        CancellationToken cancellationToken = default)
    {
        return await QueueScrapeEndpointAsync(
            gameUrlId,
            page,
            ScrapeOperation.ScrapePageEndpoint,
            ScrapeOperation.WebScrapeType,
            validatePage: true,
            cancellationToken: cancellationToken);
    }

    [HttpPost("scrape-jobs/scrape-public-api/gameUrl/{gameUrlId}/page/{page}")]
    public async Task<IActionResult> QueueScrapeFromPublicApiAsync(
        long gameUrlId,
        short page,
        CancellationToken cancellationToken = default)
    {
        return await QueueScrapeEndpointAsync(
            gameUrlId,
            page,
            ScrapeOperation.ScrapePublicApiEndpoint,
            ScrapeOperation.PublicApiScrapeType,
            validatePage: false,
            cancellationToken: cancellationToken);
    }

    [HttpPost("scrape-jobs/scrape-pixels/gameUrl/{gameUrlId}/page/{page}")]
    public async Task<IActionResult> QueueScrapeForPixelsAsync(
        long gameUrlId,
        short page,
        CancellationToken cancellationToken = default)
    {
        return await QueueScrapeEndpointAsync(
            gameUrlId,
            page,
            ScrapeOperation.ScrapePixelsEndpoint,
            ScrapeOperation.PixelScrapeType,
            validatePage: false,
            cancellationToken: cancellationToken);
    }

    [HttpGet("scrape-history")]
    public async Task<IActionResult> GetScrapeHistoryAsync(
        [FromQuery] int take = 100,
        CancellationToken cancellationToken = default)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        take = Math.Clamp(take, 1, 500);

        var history = await scrapeHistoryData.GetHistoryAsync(userId, take, cancellationToken);
        return Ok(history);
    }

    [HttpGet("scrape-history/{id:long}")]
    public async Task<IActionResult> GetScrapeHistoryDetailAsync(
        long id,
        CancellationToken cancellationToken = default)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        var detail = await scrapeHistoryData.GetDetailAsync(id, userId, cancellationToken);
        if (detail is null)
        {
            return NotFound();
        }

        return Ok(detail);
    }

    [HttpPost("scrape-history/{id:long}/rerun")]
    public async Task<IActionResult> RerunScrapeHistoryAsync(
        long id,
        CancellationToken cancellationToken = default)
    {
        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        var original = await scrapeHistoryData.GetRerunSourceAsync(id, userId, cancellationToken);
        if (original is null)
        {
            return NotFound();
        }

        var gameUrl = await scrapeHistoryData.GetOwnedGameUrlSnapshotAsync(
            original.GameUrlId,
            userId,
            cancellationToken);
        if (gameUrl is null)
        {
            return NotFound("Original Product List no longer exists.");
        }

        try
        {
            var result = await ExecuteScrapeServiceAsync(
                original.Endpoint,
                original.GameUrlId,
                original.Page);

            cache.Set(
                ScrapeOperation.GetCacheKey(original.Endpoint, original.GameUrlId, original.Page),
                result,
                TimeSpan.FromMinutes(5));

            var newRecord = await scrapeHistoryData.AddHistoryAsync(
                userId,
                gameUrl,
                original.Page,
                original.Endpoint,
                original.ScrapeType,
                result,
                errorText: null,
                cancellationToken);

            return Ok(new ScrapeHistoryRerunResponseDto
            {
                History = ToSummaryDto(newRecord, gameUrl.GameUrlName),
                Results = result
            });
        }
        catch (Exception ex)
        {
            var mapped = ScrapeErrorResult.FromException(original.Endpoint, ex);

            LogScrapeException(ex, mapped);

            var newRecord = await scrapeHistoryData.AddHistoryAsync(
                userId,
                gameUrl,
                original.Page,
                original.Endpoint,
                original.ScrapeType,
                results: null,
                errorText: mapped.Message,
                cancellationToken);

            return StatusCode(mapped.StatusCode, new ScrapeHistoryRerunResponseDto
            {
                History = ToSummaryDto(newRecord, gameUrl.GameUrlName),
                Results = [],
                ErrorText = mapped.Message
            });
        }
    }

    [HttpPost("scrape-history/{id:long}/rerun-async")]
    public async Task<IActionResult> RerunScrapeHistoryAsyncQueued(
        long id,
        CancellationToken cancellationToken = default)
    {
        if (!rabbitMq.Enabled)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, "RabbitMQ is not enabled.");
        }

        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        var original = await scrapeHistoryData.GetRerunSourceAsync(id, userId, cancellationToken);
        if (original is null)
        {
            return NotFound();
        }

        var gameUrl = await scrapeHistoryData.GetOwnedGameUrlSnapshotAsync(
            original.GameUrlId,
            userId,
            cancellationToken);
        if (gameUrl is null)
        {
            return NotFound("Original Product List no longer exists.");
        }

        return await QueueScrapeForGameUrlAsync(
            userId,
            gameUrl,
            original.Page,
            original.Endpoint,
            original.ScrapeType,
            cancellationToken);
    }

    #region Not Done
    //[HttpGet("pixel-info/gameUrl/{gameUrlId}")]
    //public async Task<IActionResult> GetPixelInfoFromSourceAsync(long gameUrlId, string srcUrl)
    //{
    //    using (logger.BeginScope("{Controller}.{Action}", nameof(SteamController), nameof(GetPixelInfoFromSourceAsync)))
    //    {
    //        try
    //        {
    //            if (gameUrlId <= 0 || string.IsNullOrWhiteSpace(srcUrl))
    //            {
    //                return BadRequest("Invalid parameters.");
    //            }

    //            var cacheKey = string.Format(CacheKeys.PixelInfo, gameUrlId, srcUrl);

    //            if (cache.TryGetValue(cacheKey, out object cached))
    //            {
    //                return Ok(cached);
    //            }

    //            var result = await steamService.GetPixelInfoFromSource(gameUrlId, srcUrl);

    //            cache.Set(cacheKey, result, TimeSpan.FromMinutes(10));
    //            return Ok(result);
    //        }
    //        catch (Exception ex)
    //        {
    //            logger.LogError(ex, "Request failed.");
    //            return StatusCode(500, ex.Message);
    //        }
    //    }
    //}

    /*[HttpGet("scrape-product-page/{gameId}/pixels")]
    public async Task<IActionResult> ScrapeProductForPixelsAsync(long gameId, string productName)
    {
        using (logger.BeginScope("{Controller}.{Action}", nameof(SteamController), nameof(ScrapeProductForPixelsAsync)))
        {
            try
            {
                var cacheKey = string.Format(CacheKeys.ProductPixels, gameId, productName);

                if (cache.TryGetValue(cacheKey, out object cached))
                {
                    return Ok(cached);
                }

                var result = await steamService.ScrapeProductPixels(gameId, productName);

                cache.Set(cacheKey, result, TimeSpan.FromMinutes(10));
                return Ok(result);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "Request failed.");
                return StatusCode(500, ex.Message);
            }
        }
    }*/
    #endregion

    private async Task<IActionResult> RunScrapeEndpointAsync(
        long gameUrlId,
        short page,
        string endpoint,
        string scrapeType,
        bool validatePage = false)
    {
        using (logger.BeginScope("{Controller}.{Endpoint}", nameof(SteamController), endpoint))
        {
            var userId = User.GetUserId();
            OwnedGameUrlSnapshot? gameUrl = null;

            try
            {
                if (validatePage && (page < 0 || page > short.MaxValue))
                {
                    throw new ArgumentOutOfRangeException(nameof(page));
                }

                if (userId is null)
                {
                    return Unauthorized();
                }

                gameUrl = await scrapeHistoryData.GetOwnedGameUrlSnapshotAsync(
                    gameUrlId,
                    userId,
                    CancellationToken.None);
                if (gameUrl is null)
                {
                    return NotFound();
                }

                var cacheKey = ScrapeOperation.GetCacheKey(endpoint, gameUrlId, page);

                if (cache.TryGetValue(cacheKey, out object? cached))
                {
                    await TryAddScrapeHistoryAsync(userId, gameUrl, page, endpoint, scrapeType, cached, errorText: null);
                    return Ok(cached);
                }

                var result = await scrapeExecution.ExecuteAsync(endpoint, gameUrlId, page);

                cache.Set(cacheKey, result, TimeSpan.FromMinutes(5));
                await TryAddScrapeHistoryAsync(userId, gameUrl, page, endpoint, scrapeType, result, errorText: null);

                return Ok(result);
            }
            catch (Exception ex)
            {
                var mapped = ScrapeErrorResult.FromException(endpoint, ex);
                LogScrapeException(ex, mapped);

                if (userId is not null && gameUrl is not null)
                {
                    await TryAddScrapeHistoryAsync(
                        userId,
                        gameUrl,
                        page,
                        endpoint,
                        scrapeType,
                        results: null,
                        errorText: mapped.Message);
                }

                return StatusCode(mapped.StatusCode, mapped.Message);
            }
        }
    }

    private async Task<IActionResult> QueueScrapeEndpointAsync(
        long gameUrlId,
        short page,
        string endpoint,
        string scrapeType,
        bool validatePage,
        CancellationToken cancellationToken)
    {
        if (!rabbitMq.Enabled)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, "RabbitMQ is not enabled.");
        }

        if (validatePage && page < 0)
        {
            return BadRequest("Invalid page.");
        }

        var userId = User.GetUserId();
        if (userId is null)
        {
            return Unauthorized();
        }

        var gameUrl = await scrapeHistoryData.GetOwnedGameUrlSnapshotAsync(
            gameUrlId,
            userId,
            cancellationToken);
        if (gameUrl is null)
        {
            return NotFound();
        }

        return await QueueScrapeForGameUrlAsync(
            userId,
            gameUrl,
            page,
            endpoint,
            scrapeType,
            cancellationToken);
    }

    private async Task<IActionResult> QueueScrapeForGameUrlAsync(
        string userId,
        OwnedGameUrlSnapshot gameUrl,
        short page,
        string endpoint,
        string scrapeType,
        CancellationToken cancellationToken)
    {
        var correlationId = Guid.NewGuid().ToString("N");
        var history = await scrapeHistoryData.CreateQueuedHistoryAsync(
            userId,
            gameUrl,
            page,
            endpoint,
            scrapeType,
            correlationId,
            cancellationToken);

        try
        {
            using var publishTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            publishTimeout.CancelAfter(TimeSpan.FromSeconds(3));
            await messagePublisher.PublishAsync(
                rabbitMq.ScrapeRequestQueueName,
                new ScrapeRequested(
                    history.Id,
                    userId,
                    gameUrl.GameUrlId,
                    page,
                    endpoint,
                    scrapeType,
                    history.Date,
                    correlationId),
                publishTimeout.Token);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception exception)
        {
            // The recovery worker can claim the durable SQL job if RabbitMQ delivery fails.
            logger.LogWarning(exception, "Scrape job {HistoryId} will be recovered from SQL.", history.Id);
        }

        return BuildAcceptedScrapeJobResult(history, gameUrl.GameUrlName);
    }

    private IActionResult BuildAcceptedScrapeJobResult(
        AutomatedScrapeHistory history,
        string? gameUrlName)
    {
        var fallbackLocation = $"/steam/scrape-history/{history.Id}";
        var location = Url?.Action(nameof(GetScrapeHistoryDetailAsync), new { id = history.Id })
                       ?? fallbackLocation;

        return Accepted(location, new ScrapeJobAcceptedDto
        {
            HistoryId = history.Id,
            History = ToSummaryDto(history, gameUrlName),
            Status = (Wire.ScrapeJobStatusEnum)history.Status,
            CorrelationId = history.CorrelationId ?? string.Empty
        });
    }

    private async Task<IReadOnlyList<SteamApp.Contracts.WatchItem.WatchItemDto>> ExecuteScrapeServiceAsync(
        string endpoint,
        long gameUrlId,
        short page)
    {
        return await scrapeExecution.ExecuteAsync(endpoint, gameUrlId, page);
    }

    private async Task<AutomatedScrapeHistory?> TryAddScrapeHistoryAsync(
        string userId,
        OwnedGameUrlSnapshot gameUrl,
        short page,
        string endpoint,
        string scrapeType,
        object? results,
        string? errorText)
    {
        try
        {
            return await scrapeHistoryData.AddHistoryAsync(
                userId,
                gameUrl,
                page,
                endpoint,
                scrapeType,
                results,
                errorText,
                CancellationToken.None);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Failed to record automated scrape history.");
            return null;
        }
    }

    private static ScrapeHistorySummaryDto ToSummaryDto(AutomatedScrapeHistory history, string? gameUrlName)
    {
        return new ScrapeHistorySummaryDto
        {
            Id = history.Id,
            Endpoint = history.Endpoint,
            ScrapeType = history.ScrapeType,
            GameUrlId = history.GameUrlId,
            GameUrlName = gameUrlName,
            Page = history.Page,
            ResultCount = history.ResultCount,
            Date = history.Date,
            IsHaveError = history.IsHaveError,
            Status = (Wire.ScrapeJobStatusEnum)history.Status,
            StartedAtUtc = history.StartedAtUtc,
            CompletedAtUtc = history.CompletedAtUtc,
            CorrelationId = history.CorrelationId
        };
    }

    private void LogScrapeException(Exception ex, ScrapeErrorResult mapped)
    {
        if (mapped.LogLevel == LogLevel.Warning)
        {
            logger.LogWarning(ex, "Invalid listing.");
            return;
        }

        logger.LogError(ex, "Request failed.");
    }

}
