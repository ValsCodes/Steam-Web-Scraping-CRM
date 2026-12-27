using System.Collections.Concurrent;
using SteamApp.Application.Abstractions.Services;

namespace SteamApp.IntegrationTests.Support;

public sealed class CapturingEmailService : IEmailService
{
    private readonly ConcurrentQueue<EmailMessage> _messages = new();

    public IReadOnlyCollection<EmailMessage> Messages => _messages.ToArray();

    public Task SendAsync(
        EmailMessage message,
        CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        _messages.Enqueue(message);
        return Task.CompletedTask;
    }

    public void Clear()
    {
        while (_messages.TryDequeue(out _))
        {
        }
    }

    public async Task<bool> TrySendVerificationAsync(EmailMessage message, CancellationToken cancellationToken)
    {
        await SendAsync(message, cancellationToken);
        return true;
    }
}
