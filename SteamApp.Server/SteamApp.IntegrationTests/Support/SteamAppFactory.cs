using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.HttpsPolicy;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using SteamApp.Application.Abstractions.Messaging;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Infrastructure.Persistence;
using SteamApp.WebAPI;
using SteamApp.WebAPI.Security;
using SteamApp.WebAPI.Workers;

namespace SteamApp.IntegrationTests.Support;

public sealed class SteamAppFactory : WebApplicationFactory<Program>
{
    private readonly Dictionary<string, string?> _originalEnvironment = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string?> _environmentValues;
    private readonly SqliteConnection _connection;
    private readonly string? _sharedDatabase;

    public SteamAppFactory(
        string environmentName = "IntegrationTesting",
        IReadOnlyDictionary<string, string?>? overrides = null,
        bool applyDefaultConfiguration = true,
        string? sharedDatabase = null)
    {
        EnvironmentName = environmentName;
        SteamService = new FakeSteamService();
        WishlistService = new FakeWishlistService();
        EmailService = new CapturingEmailService();
        MessagePublisher = new CapturingMessagePublisher();
        _sharedDatabase = sharedDatabase;
        _connection = new SqliteConnection(sharedDatabase == null
            ? "Data Source=:memory:"
            : new SqliteConnectionStringBuilder { DataSource = sharedDatabase, Mode = SqliteOpenMode.Memory, Cache = SqliteCacheMode.Shared }.ToString());
        _connection.Open();

        _environmentValues = applyDefaultConfiguration
            ? CreateDefaultEnvironment()
            : new Dictionary<string, string?>(StringComparer.Ordinal);

        if (overrides != null)
        {
            foreach (var (key, value) in overrides)
            {
                _environmentValues[key] = value;
            }
        }

        ApplyEnvironment();
    }

    public string EnvironmentName { get; }
    public FakeSteamService SteamService { get; }
    public FakeWishlistService WishlistService { get; }
    public CapturingEmailService EmailService { get; }
    public CapturingMessagePublisher MessagePublisher { get; }

    public HttpClient CreateAnonymousClient()
    {
        return CreateClient(new WebApplicationFactoryClientOptions
        {
            AllowAutoRedirect = false,
            BaseAddress = new Uri("https://localhost")
        });
    }

    public HttpClient CreateAuthenticatedClient(
        string scope = SecurityPolicies.UserScope,
        DateTime? expiresUtc = null,
        DateTime? authenticationTimeUtc = null,
        bool includeAuthenticationTime = true,
        bool includeSessionStamp = true)
    {
        var client = CreateAnonymousClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue(
                "Bearer",
                IntegrationJwt.CreateToken(
                    scope,
                    expiresUtc,
                    authenticationTimeUtc,
                    includeAuthenticationTime,
                    includeSessionStamp));

        return client;
    }

    public Task ResetDatabaseAsync()
    {
        SteamService.Reset();
        WishlistService.Reset();
        EmailService.Clear();
        MessagePublisher.Clear();
        return IntegrationSeed.SeedAsync(Services);
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment(EnvironmentName);
        builder.ConfigureLogging(logging => logging.ClearProviders());
        builder.ConfigureServices(services =>
        {
            var manualCheckWorker = services.SingleOrDefault(descriptor =>
                descriptor.ServiceType == typeof(IHostedService) &&
                descriptor.ImplementationType == typeof(ManualCheckWorker));
            if (manualCheckWorker is not null)
            {
                services.Remove(manualCheckWorker);
            }

            services.RemoveAll<IDatabaseProvider>();
            services.RemoveAll<IDbContextOptionsConfiguration<ApplicationDbContext>>();
            services.RemoveAll<DbContextOptions>();
            services.RemoveAll<DbContextOptions<ApplicationDbContext>>();
            services.RemoveAll<IDbContextFactory<ApplicationDbContext>>();
            services.RemoveAll<ApplicationDbContext>();
            services.AddDbContextFactory<ApplicationDbContext>(opts =>
            {
                if (_sharedDatabase == null)
                {
                    opts.UseSqlite(_connection);
                }
                else
                {
                    opts.UseSqlite(_connection.ConnectionString);
                }
            });
            services.Configure<HttpsRedirectionOptions>(opts =>
                opts.HttpsPort = 443);

            services.RemoveAll<ISteamService>();
            services.AddSingleton<ISteamService>(SteamService);

            services.RemoveAll<IWishlistService>();
            services.AddSingleton<IWishlistService>(WishlistService);

            services.RemoveAll<IEmailService>();
            services.AddSingleton<IEmailService>(EmailService);

            services.RemoveAll<IMessagePublisher>();
            services.AddSingleton<IMessagePublisher>(MessagePublisher);
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);

        if (disposing)
        {
            _connection.Dispose();
            RestoreEnvironment();
        }
    }

    private static Dictionary<string, string?> CreateDefaultEnvironment()
    {
        return new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["ConnectionStrings__DefaultConnection"] =
                "Server=(localdb)\\MSSQLLocalDB;Database=SteamAppIntegrationTests;Trusted_Connection=True;TrustServerCertificate=True;",
            ["JwtSettings__Key"] = IntegrationJwt.Key,
            ["JwtSettings__Issuer"] = IntegrationJwt.Issuer,
            ["JwtSettings__Audience"] = IntegrationJwt.Audience,
            ["JwtSettings__DurationMinutes"] = "60",
            ["AllowedHosts"] = "localhost;127.0.0.1;app.example.test",
            ["Cors__AllowedOrigins__0"] = "https://spa.example.test",
            ["Authentication__AllowRegistration"] = "true",
            ["Database__EnsureIdentitySchemaOnStartup"] = "false",
            ["Database__ApplyMigrationsOnStartup"] = "false",
            ["Workers__WishlistCheck__Enabled"] = "false",
            ["Clients__0__ClientId"] = "integration-client",
            ["Clients__0__ClientSecretHash"] = Sha256Hex("integration-secret"),
            ["Clients__0__AllowedScope"] = SecurityPolicies.UserScope,
            ["Clients__1__ClientId"] = "internal-client",
            ["Clients__1__ClientSecretHash"] = Sha256Hex("internal-secret"),
            ["Clients__1__AllowedScope"] = SecurityPolicies.InternalScope
        };
    }

    private void ApplyEnvironment()
    {
        foreach (var (key, value) in _environmentValues)
        {
            _originalEnvironment[key] = Environment.GetEnvironmentVariable(key);
            Environment.SetEnvironmentVariable(key, value);
        }
    }

    private void RestoreEnvironment()
    {
        foreach (var (key, value) in _originalEnvironment)
        {
            Environment.SetEnvironmentVariable(key, value);
        }
    }

    private static string Sha256Hex(string value)
    {
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    }
}
