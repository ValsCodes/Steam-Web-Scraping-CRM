using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Moq;
using SteamApp.WebAPI;

namespace SteamApp.Tests.ErrorHandling;

[TestFixture]
public sealed class RequestTimingMiddlewareTests
{
    [TestCase(200, LogLevel.Information, "Completed")]
    [TestCase(409, LogLevel.Warning, "Rejected")]
    public async Task InvokeAsync_Response_LogsOutcomeAndDuration(int status, LogLevel level, string outcome)
    {
        var context = new DefaultHttpContext();
        context.Response.StatusCode = status;
        var logger = new Mock<ILogger<RequestTimingMiddleware>>();
        var middleware = new RequestTimingMiddleware(_ => Task.CompletedTask, logger.Object);

        await middleware.InvokeAsync(context);

        var entry = logger.Invocations.Single();
        Assert.That(entry.Arguments[0], Is.EqualTo(level));
        Assert.That(entry.Arguments[2]?.ToString(), Does.Contain(outcome).And.Contain(" ms").And.Contain(context.TraceIdentifier));
    }

    [Test]
    public async Task InvokeAsync_ClientDisconnect_LogsCancellationAndPropagates()
    {
        var context = new DefaultHttpContext { RequestAborted = new CancellationToken(true) };
        var logger = new Mock<ILogger<RequestTimingMiddleware>>();
        var middleware = new RequestTimingMiddleware(request => Task.FromCanceled(request.RequestAborted), logger.Object);

        await Assert.CatchAsync<OperationCanceledException>(() => middleware.InvokeAsync(context));

        Assert.That(logger.Invocations.Single().Arguments[2]?.ToString(), Does.Contain("Cancelled"));
    }

    [Test]
    public async Task InvokeAsync_Exception_LogsOnlySafeMetadataAndPropagates()
    {
        var logger = new Mock<ILogger<RequestTimingMiddleware>>();
        var middleware = new RequestTimingMiddleware(_ => throw new InvalidOperationException("private details"), logger.Object);

        await Assert.ThrowsAsync<InvalidOperationException>(() => middleware.InvokeAsync(new DefaultHttpContext()));

        var message = logger.Invocations.Single().Arguments[2]?.ToString();
        Assert.That(message, Does.Contain("InvalidOperationException").And.Not.Contain("private details"));
    }
}
