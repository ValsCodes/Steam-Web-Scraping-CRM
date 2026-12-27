using SteamApp.Application.DTOs.ManualCheck;

namespace SteamApp.WebAPI.Workers;

internal sealed class ManualCheckQueueControl(long runId) : IDisposable
{
    private readonly CancellationTokenSource _cancellation = new();
    private readonly CancellationTokenSource _pause = new();
    private readonly object _gate = new();
    private int _activeSignals;
    private bool _disposalRequested;

    public long RunId { get; } = runId;
    public Guid WorkItemId { get; } = Guid.NewGuid();
    public bool IsPauseRequested
    {
        get
        {
            lock (_gate)
            {
                return !_disposalRequested && _pause.IsCancellationRequested;
            }
        }
    }

    public ManualCheckQueueItem CreateWorkItem() =>
        new(RunId, WorkItemId, _cancellation.Token, _pause.Token);

    public bool TryPause() => TryCancelSource(_pause);

    public bool TryCancel() => TryCancelSource(_cancellation);

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposalRequested)
            {
                return;
            }

            _disposalRequested = true;
            if (_activeSignals == 0)
            {
                DisposeSources();
            }
        }
    }

    private bool TryCancelSource(CancellationTokenSource source)
    {
        lock (_gate)
        {
            if (_disposalRequested)
            {
                return false;
            }

            _activeSignals++;
        }

        try
        {
            source.Cancel();
            return true;
        }
        finally
        {
            lock (_gate)
            {
                _activeSignals--;
                if (_disposalRequested && _activeSignals == 0)
                {
                    DisposeSources();
                }
            }
        }
    }

    private void DisposeSources()
    {
        _cancellation.Dispose();
        _pause.Dispose();
    }
}
