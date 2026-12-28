using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.DependencyInjection.Extensions;
using SteamApp.Application.Abstractions.Persistence;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Application.JsonObjects;
using SteamApp.Contracts.AutomaticQueue;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Domain.Entities;
using SteamApp.Domain.Enums;
using SteamApp.Infrastructure.Persistence;
using SteamApp.IntegrationTests.Support;
using SteamApp.WebAPI.Workers;
using Wire = SteamApp.Contracts.Enums;

namespace SteamApp.IntegrationTests.Controllers;

[TestFixture]
[NonParallelizable]
public sealed class PendingProductBrowserTests
{
    [Test]
    [Explicit("Requires the local Angular server, development certificate and Playwright Chromium.")]
    public Task PendingProducts_ManualAndRepeatedQueue_ApplyExclusionsToTheCorrectRuns() =>
        RunBrowserAsync("skips and saved exclusions");

    [Test]
    [Explicit("Requires the local Angular server, development certificate and Playwright Chromium.")]
    public Task PersonalOrder_ReloadDuringActiveQueue_UpdatesOnlyRemainingChecks() =>
        RunBrowserAsync("personal order");

    private static async Task RunBrowserAsync(string scenario)
    {
        var client = Path.GetFullPath(Path.Combine(TestContext.CurrentContext.TestDirectory,
            "../../../../../SteamApp.Client"));
        var gate = Path.Combine(TestContext.CurrentContext.WorkDirectory, $"listing-{Guid.NewGuid():N}.ready");
        using var root = new SteamAppFactory(
            overrides: new Dictionary<string, string?>
            {
                ["Cors__AllowedOrigins__0"] = "https://localhost:4300",
                ["JwtSettings__Key"] = Convert.ToHexString(RandomNumberGenerator.GetBytes(48))
            },
            sharedDatabase: $"products-{Guid.NewGuid():N}");
        using var app = root.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.RemoveAll<IManualCheckListingSource>();
            services.AddSingleton<IManualCheckListingSource>(new LocalListings(gate));
        }));
        app.UseKestrel(options => options.Listen(IPAddress.Loopback, 0, listen => listen.UseHttps()));
        var services = app.Services;
        var token = TestContext.CurrentContext.CancellationToken;
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.That(db.Database.IsSqlite(), Is.True);
        var connection = new SqliteConnectionStringBuilder(db.Database.GetDbConnection().ConnectionString);
        Assert.That(connection.Mode, Is.EqualTo(SqliteOpenMode.Memory));
        await IntegrationSeed.SeedAsync(services);
        using var worker = ActivatorUtilities.CreateInstance<ManualCheckWorker>(services);
        await worker.StartAsync(token);
        await SeedChecksAsync(scope.ServiceProvider, db, token);
        var server = services.GetRequiredService<IServer>();
        var address = new Uri(server.Features.Get<IServerAddressesFeature>()!.Addresses.Single());
        var start = new ProcessStartInfo("node")
        {
            WorkingDirectory = client,
            UseShellExecute = false,
            ArgumentList =
            {
                "node_modules/@playwright/test/cli.js", "test", "--config=isolated.config.ts", "--workers=1",
                "--grep", scenario
            }
        };
        if (Environment.GetEnvironmentVariable("STEAMAPP_HEADED") == "1")
        {
            start.ArgumentList.Add("--headed");
        }
        start.Environment["NODE_USE_SYSTEM_CA"] = "1";
        start.Environment["STEAMAPP_FIXTURE_API"] = $"https://localhost:{address.Port}";
        start.Environment["STEAMAPP_FIXTURE_GATE"] = gate;
        start.Environment["STEAMAPP_FIXTURE_NAME"] = IntegrationSeed.UserName;
        start.Environment["STEAMAPP_FIXTURE_PASSWORD"] = IntegrationSeed.UserPassword;
        using var process = Process.Start(start) ?? throw new InvalidOperationException("Could not start Playwright.");
        try
        {
            await process.WaitForExitAsync(token).WaitAsync(TimeSpan.FromMinutes(4), token);
            Assert.That(process.ExitCode, Is.Zero, "Playwright product workflow failed.");
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
            }
            await worker.StopAsync(CancellationToken.None);
            File.Delete(gate);
        }
    }

    private static async Task SeedChecksAsync(IServiceProvider services, ApplicationDbContext db, CancellationToken token)
    {
        const string owner = IntegrationSeed.UserId;
        var source = await db.GameUrls.SingleAsync(x => x.Id == 1, token);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        foreach (var (id, name) in new[] { (3, "Sample wrench"), (4, "Sample clamp") })
        {
            db.Products.Add(new Product { Id = id, GameId = 1, Name = name, IsActive = true });
            db.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = id });
        }
        await db.SaveChangesAsync(token);

        var manual = services.GetRequiredService<IManualCheckDataService>();
        var preset = await manual.CreateGlobalPresetAsync(owner, new ManualCheckPresetWriteDto
        {
            GameId = 1,
            GameUrlIds = [1],
            Name = "Fixture preset",
            ListingLimit = 10,
            Criteria = [new ManualCheckCriterionDto { ValueContains = "Unusual" }]
        }, token);

        var queues = services.GetRequiredService<IAutomaticQueueDataService>();
        var blocks = Enumerable.Range(0, 2).Select(_ => new AutomaticQueueBlockWriteDto
        {
            Key = Guid.NewGuid(),
            Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
            GameUrlId = 1,
            TemplateMode = Wire.AutomaticQueueTemplateModeEnum.SavedPreset,
            PresetId = preset.Id,
            ProductIds = [1, 3, 4]
        }).ToList();
        await queues.CreateDefinitionAsync(owner, new AutomaticQueueWriteDto
        {
            Name = "Isolated check",
            Blocks = blocks
        }, token);
        var run = await manual.CreateRunAsync(owner, 1, preset.Id, null, false, [1, 3, 4], token);
        await manual.PauseAsync(run.Id, token);
    }

    // Keep the first listing in flight while Playwright changes the remaining products.
    private sealed class LocalListings(string gate) : IManualCheckListingSource
    {
        public TimeSpan DefaultCheckDelay => TimeSpan.Zero;

        public string SelectUserAgent(long runId) => "Playwright";

        public async Task<Listing> FetchListingAsync(
            Uri uri, bool bypassCache, string userAgent, CancellationToken cancellationToken)
        {
            while (!File.Exists(gate))
            {
                await Task.Delay(100, cancellationToken);
            }

            return new Listing { Success = true, TotalCount = 0 };
        }
    }
}
