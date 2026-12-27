using System.Collections.Concurrent;
using System.Threading.Channels;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Application.DTOs.ManualCheck;

namespace SteamApp.WebAPI.Workers;

public sealed class ManualCheckQueue : IManualCheckQueue
{
    private readonly Channel<ManualCheckQueueItem> _channel = Channel.CreateUnbounded<ManualCheckQueueItem>(
        new UnboundedChannelOptions
        {
            SingleReader = true,
            SingleWriter = false
        });
    private readonly ConcurrentDictionary<Guid, ManualCheckQueueControl> _controls = new();
    private readonly ConcurrentDictionary<long, Guid> _currentWorkItems = new();

    public async ValueTask EnqueueAsync(long runId, CancellationToken cancellationToken = default)
    {
        var control = new ManualCheckQueueControl(runId);
        var workItem = control.CreateWorkItem();
        if (!_controls.TryAdd(control.WorkItemId, control))
        {
            control.Dispose();
            throw new InvalidOperationException($"Unable to register manual check run {runId}.");
        }

        try
        {
            SetCurrentWorkItem(control);
            await _channel.Writer.WriteAsync(workItem, cancellationToken);
        }
        catch
        {
            Complete(runId, control.WorkItemId);
            throw;
        }
    }

    public async IAsyncEnumerable<ManualCheckQueueItem> ReadAllAsync(
        [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await foreach (var workItem in _channel.Reader.ReadAllAsync(cancellationToken))
        {
            if (IsCurrent(workItem.RunId, workItem.WorkItemId))
            {
                yield return workItem;
            }
            else
            {
                Complete(workItem.RunId, workItem.WorkItemId);
            }
        }
    }

    public bool TryPause(long runId)
    {
        return TryGetCurrentControl(runId, out var control) && control.TryPause();
    }

    public bool TryCancel(long runId)
    {
        return TryGetCurrentControl(runId, out var control) && control.TryCancel();
    }

    public void Complete(long runId, Guid workItemId)
    {
        RemoveCurrent(runId, workItemId);
        if (_controls.TryRemove(workItemId, out var control))
        {
            control.Dispose();
        }
    }

    private void SetCurrentWorkItem(ManualCheckQueueControl control)
    {
        while (true)
        {
            if (!_currentWorkItems.TryGetValue(control.RunId, out var existingWorkItemId))
            {
                if (_currentWorkItems.TryAdd(control.RunId, control.WorkItemId))
                {
                    return;
                }

                continue;
            }

            if (!_controls.TryGetValue(existingWorkItemId, out var existingControl) ||
                !existingControl.IsPauseRequested)
            {
                throw new InvalidOperationException($"Manual check run {control.RunId} is already queued.");
            }

            if (_currentWorkItems.TryUpdate(control.RunId, control.WorkItemId, existingWorkItemId))
            {
                return;
            }
        }
    }

    private bool TryGetCurrentControl(long runId, out ManualCheckQueueControl control)
    {
        if (_currentWorkItems.TryGetValue(runId, out var workItemId) &&
            _controls.TryGetValue(workItemId, out var currentControl))
        {
            control = currentControl;
            return true;
        }

        control = null!;
        return false;
    }

    private bool IsCurrent(long runId, Guid workItemId)
    {
        return _currentWorkItems.TryGetValue(runId, out var currentWorkItemId) &&
               currentWorkItemId == workItemId;
    }

    private void RemoveCurrent(long runId, Guid workItemId)
    {
        var pair = new KeyValuePair<long, Guid>(runId, workItemId);
        ((ICollection<KeyValuePair<long, Guid>>)_currentWorkItems).Remove(pair);
    }
}
