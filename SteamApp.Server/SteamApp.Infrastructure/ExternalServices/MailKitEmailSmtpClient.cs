using MailKit;
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;

namespace SteamApp.Infrastructure.ExternalServices;

internal sealed class MailKitEmailSmtpClient : IEmailSmtpClient
{
    private readonly SmtpClient _client = new();

    public void AllowInvalidServerCertificate()
    {
        _client.ServerCertificateValidationCallback = (_, _, _, _) => true;
    }

    public Task ConnectAsync(
        string host,
        int port,
        SecureSocketOptions options,
        CancellationToken cancellationToken)
    {
        return _client.ConnectAsync(host, port, options, cancellationToken);
    }

    public Task AuthenticateAsync(
        string userName,
        string password,
        CancellationToken cancellationToken)
    {
        return _client.AuthenticateAsync(userName, password, cancellationToken);
    }

    public Task SendAsync(
        MimeMessage message,
        CancellationToken cancellationToken)
    {
        return _client.SendAsync(message, cancellationToken);
    }

    public Task DisconnectAsync(
        bool quit,
        CancellationToken cancellationToken)
    {
        return _client.DisconnectAsync(quit, cancellationToken);
    }

    public ValueTask DisposeAsync()
    {
        _client.Dispose();
        return ValueTask.CompletedTask;
    }
}
