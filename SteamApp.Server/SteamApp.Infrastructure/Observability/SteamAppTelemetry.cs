using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace SteamApp.Infrastructure.Observability;

public static class SteamAppTelemetry
{
    public const string ActivitySourceName = "SteamApp.WebAPI";
    public const string MeterName = "SteamApp.WebAPI";
    public const string SuccessOutcome = "success";
    internal const string SkippedOutcome = "skipped";
    public const string CancelledOutcome = "cancelled";
    public const string ErrorOutcome = "error";

    private static readonly ActivitySource _activitySource = new(ActivitySourceName);
    private static readonly Meter _meter = new(MeterName);
    private static readonly Counter<long> _backgroundOperationCount =
        _meter.CreateCounter<long>("steamapp.background.operation.count", "{operation}");
    private static readonly Histogram<double> _backgroundOperationDuration =
        _meter.CreateHistogram<double>("steamapp.background.operation.duration", "s");
    private static readonly Histogram<double> _messagingQueueDelay =
        _meter.CreateHistogram<double>("steamapp.messaging.queue.delay", "s");

    public static Activity? StartOperation(string operation)
    {
        var activity = _activitySource.StartActivity(operation, ActivityKind.Internal);
        activity?.SetTag("steamapp.operation", operation);
        return activity;
    }

    public static void MarkError(Activity? activity)
    {
        activity?.SetTag("steamapp.outcome", ErrorOutcome);
        activity?.SetStatus(ActivityStatusCode.Error);
    }

    internal static void MarkSkipped(Activity? activity)
    {
        activity?.SetTag("steamapp.outcome", SkippedOutcome);
    }

    public static void CompleteOperation(
        Activity? activity,
        string operation,
        string outcome,
        TimeSpan duration)
    {
        var effectiveOutcome = activity?.GetTagItem("steamapp.outcome") as string ?? outcome;
        activity?.SetTag("steamapp.outcome", effectiveOutcome);

        TagList tags = default;
        tags.Add("steamapp.operation", operation);
        tags.Add("steamapp.outcome", effectiveOutcome);
        _backgroundOperationCount.Add(1, tags);
        _backgroundOperationDuration.Record(
            Math.Max(0, duration.TotalSeconds),
            tags);
    }

    internal static void RecordQueueDelay(
        string queue,
        DateTime requestedAtUtc,
        DateTime observedAtUtc)
    {
        TagList tags = default;
        tags.Add("messaging.destination.name", queue);
        _messagingQueueDelay.Record(
            Math.Max(0, (observedAtUtc - requestedAtUtc).TotalSeconds),
            tags);
    }
}
