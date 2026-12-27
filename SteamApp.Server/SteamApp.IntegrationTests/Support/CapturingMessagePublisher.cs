using System.Collections.Concurrent;
using SteamApp.Application.Abstractions.Messaging;

namespace SteamApp.IntegrationTests.Support;

public sealed class CapturingMessagePublisher : IMessagePublisher
{
    private readonly ConcurrentQueue<PublishedMessage> _messages = new();

    public IReadOnlyCollection<PublishedMessage> Messages => _messages.ToArray();

    public Task PublishAsync<TMessage>(
        string queueName,
        TMessage message,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        _messages.Enqueue(new PublishedMessage(queueName, message!));
        return Task.CompletedTask;
    }

    public IReadOnlyCollection<TMessage> GetMessages<TMessage>(string? queueName = null)
    {
        return _messages
            .Where(message =>
                message.Message is TMessage &&
                (queueName is null || message.QueueName == queueName))
            .Select(message => (TMessage)message.Message)
            .ToArray();
    }

    public void Clear()
    {
        while (_messages.TryDequeue(out _))
        {
        }
    }
}
