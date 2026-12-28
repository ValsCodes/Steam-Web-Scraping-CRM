using System.Diagnostics;

namespace SteamApp.WebAPI;

public sealed class RequestTimingMiddleware(RequestDelegate next, ILogger<RequestTimingMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        var started = Stopwatch.GetTimestamp();
        var operation = context.GetEndpoint()?.DisplayName ?? "Unmatched request";
        var outcome = "Completed";
        string? failure = null;
        try
        {
            await next(context);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            outcome = "Cancelled";
            throw;
        }
        catch (Exception exception)
        {
            outcome = "Failed";
            failure = exception.GetType().Name;
            throw;
        }
        finally
        {
            var status = context.Response.StatusCode;
            if (outcome == "Completed" && context.RequestAborted.IsCancellationRequested)
            {
                outcome = "Aborted";
            }
            else if (outcome == "Completed" && status >= 400)
            {
                outcome = "Rejected";
            }

            var level = failure is not null || status >= 500 ? LogLevel.Error :
                outcome == "Rejected" ? LogLevel.Warning : LogLevel.Information;
            logger.Log(level,
                "{Operation} {Outcome} in {ElapsedMs:F1} ms, status {Status}, error {ErrorType}, trace {TraceId}",
                operation, outcome, Stopwatch.GetElapsedTime(started).TotalMilliseconds,
                failure is null && outcome != "Cancelled" && outcome != "Aborted" ? status : null,
                failure, context.TraceIdentifier);
        }
    }
}
