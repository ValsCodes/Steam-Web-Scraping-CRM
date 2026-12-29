using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Application.Common.Exceptions;
using SteamApp.Application.Features.ManualChecks;
using SteamApp.Contracts.AutomaticQueue;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Contracts.Pagination;
using SteamApp.Domain.Entities;
using SteamApp.Domain.Enums;
using SteamApp.Infrastructure.Observability;
using SteamApp.Infrastructure.Persistence.Repositories;
using SteamApp.Tests.TestSupport;
using Wire = SteamApp.Contracts.Enums;

namespace SteamApp.Tests.Services;

[TestFixture]
public sealed class ManualCheckDataServiceTests
{
    [Test]
    public async Task ClaimAndSkipAsync_PersonalOrderChanges_OnlyPendingProductsMove()
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Personal order"), token);
        var user = TestDb.TestUserId;
        var setup = await service.PrepareRunSetupAsync(user, 1, preset.Id, null, null, false, [1], token);
        setup.Products.Add(new ManualCheckProductInputDto { ProductId = 2, GameUrlId = 1, ProductName = "Second" });
        setup.Products.Add(new ManualCheckProductInputDto { ProductId = 3, GameUrlId = 1, ProductName = "Third" });
        var run = await service.CreateRunFromSetupAsync(setup, token);
        Assert.That(await service.ClaimAndSkipAsync(run.Id, 0, setup, token), Is.False);
        await using (var running = database.Factory.CreateDbContext())
        {
            var row = await running.ManualCheckRuns.SingleAsync(x => x.Id == run.Id, token);
            row.Status = ManualCheckRunStatusEnum.Running;
            await running.SaveChangesAsync(token);
        }
        await service.UpdateListingLimitAsync(run.Id, 30, token);
        Assert.That(setup.ListingLimit, Is.EqualTo(10));
        database.Context.ProductListOrders.Add(new ProductListOrder
        {
            UserId = user,
            GameUrlId = 1,
            ProductIdsJson = "[3,2,1]",
            Revision = Guid.NewGuid()
        });
        database.Context.SaveChanges();

        var pending = await service.PendingAsync(user, run.Id, false, token);
        Assert.That(pending.Select(x => x.ProductId), Is.EqualTo(new long[] { 3, 2 }));
        Assert.That(await service.ClaimAndSkipAsync(run.Id, 1, setup, token), Is.False);
        Assert.That(setup.ListingLimit, Is.EqualTo(30));
        Assert.That(setup.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 1, 3, 2 }));
    }

    [TestCase(false)]
    [TestCase(true)]
    public async Task RequeueAsync_AfterTurn_OnlyAppendsOnce(bool lastClaimed)
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Late restore"), token);
        var user = TestDb.TestUserId;
        var setup = await service.PrepareRunSetupAsync(user, 1, preset.Id, null, null, false, [1], token);
        setup.Products.Add(new ManualCheckProductInputDto { ProductId = 2, GameUrlId = 1, ProductName = "Second" });
        var run = await service.CreateRunFromSetupAsync(setup, token);

        Assert.That(await service.SkipAsync(user, run.Id, false, 1, 1, false, token), Is.True);
        Assert.That(await service.ClaimAndSkipAsync(run.Id, 0, setup, token), Is.True);
        if (lastClaimed)
        {
            Assert.That(await service.ClaimAndSkipAsync(run.Id, 1, setup, token), Is.False);
        }
        Assert.That(await service.RequeueAsync(user, run.Id, false, 1, 1, token), Is.True);
        Assert.That(await service.RequeueAsync(user, run.Id, false, 1, 1, token), Is.False);
        if (!lastClaimed)
        {
            Assert.That(await service.ClaimAndSkipAsync(run.Id, 1, setup, token), Is.False);
        }
        Assert.That(await service.ClaimAndSkipAsync(run.Id, 2, setup, token), Is.False);
        Assert.That(setup.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 1, 2, 1 }));
        Assert.That(await service.PendingAsync(user, run.Id, false, token), Is.Empty);
    }

    [Test]
    public async Task InactivePreset_BlocksFreshRunsButAllowsResumeAndRestoresPreferences()
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var user = TestDb.TestUserId;
        database.Context.GameUrls.Single(x => x.Id == 1).PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Toggle");
        var preset = await service.CreateGlobalPresetAsync(user, input, token);
        var run = await service.CreateRunAsync(user, 1, preset.Id, null, false, [1], token);
        await service.PauseAsync(run.Id, token);
        await service.UpdateListingLimitAsync(run.Id, 35, token);
        input.IsActive = false;
        await service.UpdateGlobalPresetAsync(user, preset.Id, input, token);
        var inactive = (await service.GetPresetsAsync(user, null, 1, token)).Single(x => x.Id == preset.Id);
        Assert.That(inactive.CanRun, Is.False);
        Assert.That(inactive.ListingLimit, Is.EqualTo(10));
        Assert.That(inactive.PreferredListingLimit, Is.EqualTo(35));
        Assert.That((await service.GetPresetsAsync("other", null, 1, token)).Single(x => x.Id == preset.Id)
            .PreferredListingLimit, Is.Null);
        await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreateRunAsync(user, 1, preset.Id, null, false, [1], token));
        await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.RerunAsync(run.Id, true, token));
        var continued = await service.ContinueAsync(run.Id, false, token);
        Assert.That(continued.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Queued));
        input.IsActive = true;
        await service.UpdateGlobalPresetAsync(user, preset.Id, input, token);
        var active = (await service.GetPresetsAsync(user, null, 1, token)).Single(x => x.Id == preset.Id);
        Assert.That(active.CanRun, Is.True);
        Assert.That(active.PreferredListingLimit, Is.EqualTo(35));
    }

    [Test]
    public async Task RemovedAssignment_BlocksMemberResumeAndRerun()
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var user = TestDb.TestUserId;
        var preset = await service.CreateGlobalPresetAsync(user, PresetInput("Shared"), token);
        var run = await service.CreateRunAsync(user, 1, preset.Id, null, false, [1], token);
        await service.PauseAsync(run.Id, token);
        await service.AssignGlobalPresetsAsync(user, 1, [], token);
        var resume = await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.ContinueAsync(run.Id, false, token));
        var rerun = await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.RerunAsync(run.Id, false, token));
        Assert.That(resume!.StatusCode, Is.EqualTo(403));
        Assert.That(rerun!.StatusCode, Is.EqualTo(403));
    }

    [Test]
    public async Task RequeueAsync_BeforeTurn_PreservesPosition()
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Order"), token);
        var user = TestDb.TestUserId;
        var setup = await service.PrepareRunSetupAsync(user, 1, preset.Id, null, null, false, [1], token);
        setup.Products.Add(new ManualCheckProductInputDto { ProductId = 2, GameUrlId = 1, ProductName = "Second" });
        var run = await service.CreateRunFromSetupAsync(setup, token);

        Assert.That(await service.SkipAsync(user, run.Id, false, 1, 1, false, token), Is.True);
        Assert.That(await service.RequeueAsync(user, run.Id, false, 1, 1, token), Is.True);
        var pending = await service.PendingAsync(user, run.Id, false, token);
        Assert.That(pending.Select(x => x.ProductId), Is.EqualTo(new long[] { 1, 2 }));
    }

    [TestCase(true)]
    [TestCase(false)]
    public async Task SkipAsync_OwnPendingProduct_RespectsScopeAndCheckOnce(bool persistent)
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Skip"), token);
        var user = TestDb.TestUserId;
        var setup = await service.PrepareRunSetupAsync(user, 1, preset.Id, null, null, false, [1], token);
        var first = await service.CreateRunFromSetupAsync(setup, token);

        Assert.That(await service.SkipAsync("someone-else", first.Id, false, 1, 1, true, token), Is.False);
        Assert.That(await service.SkipAsync(user, first.Id, false, 2, 1, true, token), Is.False);
        Assert.That(await service.SkipAsync(user, first.Id, false, 1, 1, persistent, token), Is.True);
        Assert.That(await service.ExclusionsAsync(user, 2, token), Is.Empty);
        Assert.That(await service.ExclusionsAsync("someone-else", 1, token), Is.Empty);
        await service.PauseAsync(first.Id, token);
        Assert.That((await service.PendingAsync(user, first.Id, false, token)).Single().Skipped, Is.True);

        Assert.That(await service.RequeueAsync("other", first.Id, false, 1, 1, token), Is.False);
        if (persistent)
        {
            Assert.That(await service.RequeueAsync(user, first.Id, false, 1, 1, token), Is.False);
            await service.RestoreAsync(user, 1, 1, token);
        }
        Assert.That(await service.RequeueAsync(user, first.Id, false, 1, 1, token), Is.True);
        Assert.That(await service.RequeueAsync(user, first.Id, false, 1, 1, token), Is.False);
        Assert.That((await service.PendingAsync(user, first.Id, false, token)).Single().Skipped, Is.False);

        if (persistent)
        {
            Assert.That(await service.SkipAsync(user, first.Id, false, 1, 1, true, token), Is.True);
        }
        var second = await service.CreateRunFromSetupAsync(setup, token);
        Assert.That(await service.ClaimAndSkipAsync(second.Id, 0, setup, token), Is.EqualTo(persistent));
        Assert.That(await service.SkipAsync(user, second.Id, false, 1, 1, false, token), Is.False);
        setup.CheckOnceIds = [1];
        var third = await service.CreateRunFromSetupAsync(setup, token);
        Assert.That(await service.ClaimAndSkipAsync(third.Id, 0, setup, token), Is.False);
        Assert.That((await service.ExclusionsAsync(user, 1, token)).Count, Is.EqualTo(persistent ? 1 : 0));
        await service.RestoreAsync(user, 1, 1, token);
        Assert.That(await service.ExclusionsAsync(user, 1, token), Is.Empty);
    }

    [Test]
    public async Task ExecuteAsync_AllProductsSkipped_SucceedsWithoutNetworkOrFailure()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var token = CancellationToken.None;
        var preset = await service.CreatePresetAsync(PresetInput("All skipped"), token);
        var run = await service.CreateRunAsync(TestDb.TestUserId, 1, preset.Id, null, false, [1], token);
        await service.SkipAsync(TestDb.TestUserId, run.Id, false, 1, 1, false, token);
        var worker = new ManualCheckExecutionService(
            Mock.Of<IManualCheckListingSource>(), service,
            Mock.Of<IManualCheckDelay>(MockBehavior.Strict), NullLogger<ManualCheckExecutionService>.Instance);
        await worker.ExecuteAsync(run.Id, token, token);
        var detail = await service.GetRunAsync(run.Id, token);
        Assert.That(detail!.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Succeeded));
        Assert.That(detail.SkippedProducts, Is.EqualTo(1));
        Assert.That(detail.Results.ProductTraces, Is.Empty);
        Assert.That(detail.Results.Errors, Is.Empty);
    }

    [Test]
    public async Task FavoritesOnly_LastFavoriteDeactivatedBeforeStart_CompletesWithoutSteam()
    {
        using var database = TestDb.CreateDatabase();
        var db = database.Context;
        TestDb.SeedBaseline(db);
        var source = db.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        db.ProductFavorites.Add(new ProductFavorite { ProductId = 1, UserId = TestDb.TestUserId });
        await db.SaveChangesAsync();

        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(TestDb.TestUserId, PresetInput("Favorite check"), CancellationToken.None);
        var ids = await service.GetFavoriteProductIdsAsync(TestDb.TestUserId, 1, CancellationToken.None);
        Assert.That(ids, Is.EqualTo(new long[] { 1 }));
        await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.GetFavoriteProductIdsAsync("other", 1, CancellationToken.None));
        await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.GetFavoriteProductIdsAsync(TestDb.TestUserId, 2, CancellationToken.None));
        var setup = await service.PrepareRunSetupAsync(TestDb.TestUserId, 1, preset.Id, null, null, false, ids, CancellationToken.None);
        setup.FavoritesOnly = true;
        var run = await service.CreateRunFromSetupAsync(setup, CancellationToken.None);
        db.Products.Single(x => x.Id == 1).IsActive = false;
        await db.SaveChangesAsync();
        var execution = new ManualCheckExecutionService(
            Mock.Of<IManualCheckListingSource>(MockBehavior.Strict),
            service,
            Mock.Of<IManualCheckDelay>(MockBehavior.Strict),
            NullLogger<ManualCheckExecutionService>.Instance);
        await execution.ExecuteAsync(run.Id, CancellationToken.None, CancellationToken.None);
        var detail = await service.GetRunAsync(run.Id, CancellationToken.None);
        Assert.Multiple(() =>
        {
            Assert.That(detail!.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Succeeded));
            Assert.That(detail.TotalProducts, Is.Zero);
            Assert.That(detail.CheckedProducts, Is.Zero);
            Assert.That(detail.Setup.RequestedProductIds, Is.Empty);
        });
        await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.RerunAsync(run.Id, false, CancellationToken.None));
    }

    [TestCase(false)]
    [TestCase(true)]
    public async Task ChangedListingLimit_AssignedPreset_AllowsMemberResumeAndRerun(bool legacy)
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var token = CancellationToken.None;
        var input = PresetInput("Single with custom limit");
        input.ListingLimit = 37;
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, input, token);
        var run = await service.CreateRunAsync(TestDb.TestUserId, 1, preset.Id, null, false, [1], token);
        await service.PauseAsync(run.Id, token);
        await service.UpdateListingLimitAsync(run.Id, 45, token);
        if (legacy)
        {
            await using var db = database.Factory.CreateDbContext();
            var row = await db.ManualCheckRuns.SingleAsync(x => x.Id == run.Id, token);
            var setup = JObject.Parse(row.SetupJson);
            setup.Remove(nameof(ManualCheckSetupDto.OriginalPresetListingLimit));
            row.SetupJson = setup.ToString();
            await db.SaveChangesAsync(token);
        }
        else
        {
            input.ListingLimit = 45;
            await service.UpdateGlobalPresetAsync(TestDb.TestUserId, preset.Id, input, token);
        }

        var adminCopy = await service.RerunAsync(run.Id, true, token);
        foreach (var id in new[] { run.Id, adminCopy.Id })
        {
            var copy = await service.RerunAsync(id, false, token);
            Assert.That((await service.GetRunAsync(copy.Id, token))!.Setup.ListingLimit, Is.EqualTo(45));
        }
        var resumed = await service.ContinueAsync(run.Id, false, token);
        Assert.That(resumed.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Queued));
    }

    [TestCase("cache")]
    [TestCase("inline")]
    [TestCase("override")]
    public async Task ContinueAsync_LostAdminRole_DeniesRestrictedSnapshotsBeforeStateChange(string setting)
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var token = CancellationToken.None;
        var preset = await service.CreatePresetAsync(PresetInput("Paused check"), token);
        var setup = await service.PrepareRunSetupAsync(
            TestDb.TestUserId, 1, preset.Id, null, null, setting == "cache", [1], token);
        if (setting == "inline")
        {
            setup.PresetId = null;
        }
        if (setting == "override")
        {
            setup.PresetId = null;
            setup.PresetCombination = new ManualCheckPresetCombinationDto { ListingLimit = 25 };
            setup.ListingLimit = 25;
        }
        var run = await service.CreateRunFromSetupAsync(setup, token);
        await service.PauseAsync(run.Id, token);

        var denied = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.ContinueAsync(run.Id, false, token));
        Assert.That(denied!.StatusCode, Is.EqualTo(403));
        Assert.That((await service.GetRunAsync(run.Id, token))!.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
        if (setting != "cache")
        {
            var rerunDenied = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
                service.RerunAsync(run.Id, false, token));
            Assert.That(rerunDenied!.StatusCode, Is.EqualTo(403));
        }
        var continued = await service.ContinueAsync(run.Id, true, token);
        Assert.That(continued.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Queued));
    }

    [Test]
    public async Task PresetsAndRunsHaveExplicitPersonalOwnership()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Mean Green");

        var created = await service.CreatePresetAsync(input, CancellationToken.None);
        var visible = await service.GetPresetsAsync(gameId: null, CancellationToken.None);
        var duplicate = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(input, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(visible.Select(x => x.Id), Does.Contain(created.Id));
            Assert.That(created.ListingLimit, Is.EqualTo(10));
            Assert.That(created.CooldownMinutes, Is.Null);
            Assert.That(created.Criteria[0].ValueContains, Is.EqualTo("Mean Green"));
            Assert.That(typeof(ManualCheckPreset).GetProperty("UserId"), Is.Not.Null);
            Assert.That(typeof(ManualCheckRun).GetProperty("UserId"), Is.Not.Null);
            Assert.That(created.Scope, Is.EqualTo("personal"));
            Assert.That(duplicate!.StatusCode, Is.EqualTo(409));
        });
    }

    [Test]
    public async Task CreatePresetAsync_OrderedOperatorsAndCooldown_PersistRelationally()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Ordered");
        input.CooldownMinutes = 1;
        input.CooldownSeconds = 9;
        input.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.AndNot,
            NameContains = "cannot trade"
        });

        var created = await service.CreatePresetAsync(input, CancellationToken.None);
        var operators = await service.GetConditionOperatorsAsync(CancellationToken.None);
        var storedCriteria = database.Context.ManualCheckCriteria
            .Where(x => x.ManualCheckPresetId == created.Id)
            .OrderBy(x => x.SortOrder)
            .ToList();

        Assert.Multiple(() =>
        {
            Assert.That(created.CooldownMinutes, Is.EqualTo(1));
            Assert.That(created.CooldownSeconds, Is.EqualTo(9));
            Assert.That(created.Criteria.Select(x => x.ConditionOperatorName), Is.EqualTo(new[] { null, "AND NOT" }));
            Assert.That(storedCriteria.Select(x => x.SortOrder), Is.EqualTo(new[] { 0, 1 }));
            Assert.That(storedCriteria[1].ConditionOperatorId, Is.EqualTo((long)ManualCheckConditionOperatorEnum.AndNot));
            Assert.That(operators.Select(x => x.Name), Is.EqualTo(new[] { "AND", "OR", "AND NOT", "OR NOT", "XOR", "NAND", "NOR" }));
        });
    }

    [Test]
    public async Task SavedCombination_ListingLimitRequiresExactTermsAndAvailablePresets()
    {
        using var database = TestDb.CreateSeededDatabase();
        var token = CancellationToken.None;
        var user = TestDb.TestUserId;
        database.Context.GameUrls.Single(x => x.Id == 1).PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var firstInput = PresetInput("First");
        var first = await service.CreateGlobalPresetAsync(user, firstInput, token);
        var second = await service.CreateGlobalPresetAsync(user, PresetInput("Second"), token);
        var terms = Combination(first.Id, second.Id);
        var saved = await service.SaveCombinationAsync(user, new ManualCheckCombinationDto
        {
            GameId = 1,
            Name = "Pair",
            Terms = terms.Terms,
            ListingLimit = 25
        }, token);
        var setup = await service.PrepareRunSetupAsync(user, 1, null, terms, null, false, [1], token);
        setup.SavedCombinationId = saved.Id;
        setup.ListingLimit = 55;
        var run = await service.CreateManualRunFromSetupAsync(setup, token);
        await service.PauseAsync(run.Id, token);
        await service.UpdateListingLimitAsync(run.Id, 60, token);
        var presets = await service.GetPresetsAsync(user, 1, token);
        Assert.That(presets.All(x => x.PreferredListingLimit is null), Is.True);
        Assert.That((await service.GetCombinationsAsync(user, 1, token)).Single().ListingLimit, Is.EqualTo(60));
        var changed = await service.PrepareRunSetupAsync(
            user, 1, null, Combination(second.Id, first.Id), null, false, [1], token);
        changed.SavedCombinationId = saved.Id;
        await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreateManualRunFromSetupAsync(changed, token));
        firstInput.IsActive = false;
        await service.UpdateGlobalPresetAsync(user, first.Id, firstInput, token);
        await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreateManualRunFromSetupAsync(setup, token));
        Assert.That((await service.GetCombinationsAsync(user, 1, token)).Single().ListingLimit, Is.EqualTo(60));
        Assert.That((await service.ContinueAsync(run.Id, false, token)).Status,
            Is.EqualTo(Wire.ManualCheckRunStatusEnum.Queued));
    }

    [Test]
    public async Task SaveCombination_MixedTerms_PrivateOrderedReferencesRequireAvailablePresets()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var token = CancellationToken.None;
        var first = await service.CreateGlobalPresetAsync(TestDb.TestUserId, PresetInput("Shared"), token);
        var second = await service.CreatePresetAsync(TestDb.TestUserId, PresetInput("Private"), token);
        var third = await service.CreateGlobalPresetAsync(TestDb.TestUserId, PresetInput("Another"), token);
        var terms = Combination(third.Id, first.Id).Terms;
        terms.Add(new ManualCheckPresetCombinationTermWriteDto
        {
            PresetId = second.Id,
            Operator = Wire.ManualCheckPresetCombinationOperatorEnum.Or
        });
        var input = new ManualCheckCombinationDto { GameId = 1, Name = "My mix", Terms = terms };
        await service.SaveCombinationAsync(TestDb.TestUserId, input, token);
        var reopened = (await service.GetCombinationsAsync(TestDb.TestUserId, 1, token)).Single();
        Assert.That(reopened.Name, Is.EqualTo(input.Name));
        Assert.That(reopened.Terms.Select(x => (x.PresetId, x.Operator)), Is.EqualTo(terms.Select(x => (x.PresetId, x.Operator))));
        Assert.That(await service.GetCombinationsAsync("another-user", 1, token), Is.Empty);
        var denied = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.SaveCombinationAsync("another-user", input, token));
        Assert.That(denied!.StatusCode, Is.EqualTo(404));

        await service.DeletePresetAsync(TestDb.TestUserId, second.Id, token);
        var missing = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.PrepareRunSetupAsync(TestDb.TestUserId, 1, null,
                new ManualCheckPresetCombinationWriteDto { Terms = reopened.Terms }, null, false, null, token));
        Assert.That(missing!.Message, Does.Contain(second.Id.ToString()));
    }

    [Test]
    public async Task GlobalPreset_IsReadOnlyToUsersAndCanBeClonedPersonally()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var global = await service.CreateGlobalPresetAsync(
            TestDb.TestUserId,
            PresetInput("Global starter"),
            CancellationToken.None);

        var visible = await service.GetPresetsAsync(TestDb.TestUserId, 1, 1, CancellationToken.None);
        var edit = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.UpdatePresetAsync(TestDb.TestUserId, global.Id, PresetInput("Changed"), CancellationToken.None));
        var clone = await service.ClonePresetAsync(TestDb.TestUserId, global.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(visible.Single(x => x.Id == global.Id).Scope, Is.EqualTo("global"));
            Assert.That(global.CanEdit, Is.False);
            Assert.That(global.CanClone, Is.True);
            Assert.That(edit!.StatusCode, Is.EqualTo(404));
            Assert.That(clone.Id, Is.Not.EqualTo(global.Id));
            Assert.That(clone.Scope, Is.EqualTo("personal"));
            Assert.That(clone.CanEdit, Is.True);
            Assert.That(clone.Criteria.Select(x => x.ValueContains), Is.EqualTo(global.Criteria.Select(x => x.ValueContains)));
        });
    }

    [Test]
    public async Task DeletePresetAsync_OwnedPreset_RemovesReferencingQueueBlocksOnly()
    {
        using var database = TestDb.CreateSeededDatabase();
        var now = new DateTimeOffset(2026, 10, 6, 9, 0, 0, TimeSpan.Zero);
        var service = new ManualCheckDataService(database.Factory, new MutableTimeProvider(now));
        var deletedPreset = await service.CreatePresetAsync(PresetInput("Delete me"), CancellationToken.None);
        var retainedPreset = await service.CreatePresetAsync(PresetInput("Keep me"), CancellationToken.None);
        var deletedSingleKey = Guid.NewGuid();
        var retainedSingleKey = Guid.NewGuid();
        var deletedCombinationKey = Guid.NewGuid();
        var retainedDelayKey = Guid.NewGuid();
        database.Context.AutomaticQueueDefinitions.AddRange(
            new AutomaticQueueDefinition
            {
                Id = 101,
                UserId = TestDb.TestUserId,
                Name = "Owned queue",
                CreatedAtUtc = now.UtcDateTime.AddDays(-1),
                UpdatedAtUtc = now.UtcDateTime.AddDays(-1),
                Blocks =
                [
                    QueueBlock(0, deletedSingleKey, new AutomaticQueueBlockWriteDto
                    {
                        Key = deletedSingleKey,
                        Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
                        TemplateMode = Wire.AutomaticQueueTemplateModeEnum.SavedPreset,
                        PresetId = deletedPreset.Id
                    }),
                    QueueBlock(1, retainedSingleKey, new AutomaticQueueBlockWriteDto
                    {
                        Key = retainedSingleKey,
                        Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
                        TemplateMode = Wire.AutomaticQueueTemplateModeEnum.SavedPreset,
                        PresetId = retainedPreset.Id
                    }),
                    QueueBlock(2, deletedCombinationKey, new AutomaticQueueBlockWriteDto
                    {
                        Key = deletedCombinationKey,
                        Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
                        TemplateMode = Wire.AutomaticQueueTemplateModeEnum.PresetCombination,
                        PresetCombination = Combination(deletedPreset.Id, retainedPreset.Id)
                    }),
                    QueueBlock(3, retainedDelayKey, new AutomaticQueueBlockWriteDto
                    {
                        Key = retainedDelayKey,
                        Type = Wire.AutomaticQueueBlockTypeEnum.Delay,
                        DelaySeconds = 30
                    })
                ]
            },
            new AutomaticQueueDefinition
            {
                Id = 102,
                UserId = "other-user",
                Name = "Other user's queue",
                CreatedAtUtc = now.UtcDateTime.AddDays(-1),
                UpdatedAtUtc = now.UtcDateTime.AddDays(-1),
                Blocks =
                [
                    QueueBlock(0, Guid.NewGuid(), new AutomaticQueueBlockWriteDto
                    {
                        Key = Guid.NewGuid(),
                        Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
                        TemplateMode = Wire.AutomaticQueueTemplateModeEnum.SavedPreset,
                        PresetId = deletedPreset.Id
                    })
                ]
            });
        await database.Context.SaveChangesAsync();

        await service.DeletePresetAsync(TestDb.TestUserId, deletedPreset.Id, CancellationToken.None);

        await using var verification = database.Factory.CreateDbContext();
        var ownedQueue = await verification.AutomaticQueueDefinitions
            .Include(x => x.Blocks)
            .SingleAsync(x => x.Id == 101);
        var otherQueue = await verification.AutomaticQueueDefinitions
            .Include(x => x.Blocks)
            .SingleAsync(x => x.Id == 102);
        Assert.Multiple(() =>
        {
            Assert.That(verification.ManualCheckPresets.Any(x => x.Id == deletedPreset.Id), Is.False);
            Assert.That(ownedQueue.Blocks.Select(x => x.BlockKey), Is.EquivalentTo(new[] { retainedSingleKey, retainedDelayKey }));
            Assert.That(ownedQueue.UpdatedAtUtc, Is.EqualTo(now.UtcDateTime));
            Assert.That(otherQueue.Blocks, Has.Count.EqualTo(1));
        });
    }

    [Test]
    public async Task DeletePresetAsync_WrongOwner_ReturnsNotFoundWithoutDeletingPreset()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Owned preset"), CancellationToken.None);

        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.DeletePresetAsync("other-user", preset.Id, CancellationToken.None));

        await using var verification = database.Factory.CreateDbContext();
        Assert.Multiple(() =>
        {
            Assert.That(exception!.StatusCode, Is.EqualTo(404));
            Assert.That(verification.ManualCheckPresets.Any(x => x.Id == preset.Id), Is.True);
        });
    }

    [Test]
    public async Task PresetGameUrlAssignments_FilterAndReconcileWhileAllowingUnassignedRun()
    {
        using var database = TestDb.CreateSeededDatabase();
        database.Context.GameUrls.Single(x => x.Id == 1).PartialUrl =
            "https://steamcommunity.com/market/listings/440/";
        database.Context.GameUrls.Add(new GameUrl
        {
            Id = 3,
            Name = "Inactive Manual URL",
            GameId = 1,
            ScrapingModeId = (long)ScrapingModeEnum.ManualBatch,
            PartialUrl = "https://steamcommunity.com/market/listings/440/",
            IsActive = false,
            UserId = TestDb.TestUserId
        });
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Assigned");
        var created = await service.CreatePresetAsync(input, CancellationToken.None);

        var visibleForFirst = await service.GetPresetsAsync(
            TestDb.TestUserId, 1, 1, CancellationToken.None);
        input.GameUrlIds = [3];
        var updated = await service.UpdatePresetAsync(created.Id, input, CancellationToken.None);
        var noLongerVisibleForFirst = await service.GetPresetsAsync(
            TestDb.TestUserId, 1, 1, CancellationToken.None);
        var visibleForInactive = await service.GetPresetsAsync(
            TestDb.TestUserId, 1, 3, CancellationToken.None);
        var unassignedRun = await service.CreateRunAsync(
            TestDb.TestUserId, 1, created.Id, null, false, null, CancellationToken.None);

        var duplicateInput = PresetInput("Duplicate URLs");
        duplicateInput.GameUrlIds = [1, 1];
        var duplicate = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(duplicateInput, CancellationToken.None));
        var wrongModeInput = PresetInput("Wrong mode");
        wrongModeInput.GameUrlIds = [2];
        var wrongMode = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(wrongModeInput, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(visibleForFirst.Select(x => x.Id), Does.Contain(created.Id));
            Assert.That(updated.GameUrlIds, Is.EqualTo(new long[] { 3 }));
            Assert.That(noLongerVisibleForFirst, Is.Empty);
            Assert.That(visibleForInactive.Select(x => x.Id), Does.Contain(created.Id));
            Assert.That(unassignedRun.Id, Is.GreaterThan(0));
            Assert.That(duplicate!.StatusCode, Is.EqualTo(400));
            Assert.That(wrongMode!.StatusCode, Is.EqualTo(400));
        });
    }

    [Test]
    public async Task CreateAndUpdatePresetAsync_PriceRange_PersistsAndRoundTrips()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Priced");
        input.PriceRange = new ManualCheckPriceRangeDto
        {
            Mode = Wire.ManualCheckPriceRangeModeEnum.Between,
            MinimumPriceMinorUnits = 125,
            MaximumPriceMinorUnits = 350
        };

        var created = await service.CreatePresetAsync(input, CancellationToken.None);
        input.PriceRange = new ManualCheckPriceRangeDto
        {
            Mode = Wire.ManualCheckPriceRangeModeEnum.Below,
            MaximumPriceMinorUnits = 275
        };
        var updated = await service.UpdatePresetAsync(created.Id, input, CancellationToken.None);
        var stored = database.Context.ManualCheckPresets.Single(x => x.Id == created.Id);

        Assert.Multiple(() =>
        {
            Assert.That(created.PriceRange!.Mode, Is.EqualTo(Wire.ManualCheckPriceRangeModeEnum.Between));
            Assert.That(created.PriceRange.MinimumPriceMinorUnits, Is.EqualTo(125));
            Assert.That(created.PriceRange.MaximumPriceMinorUnits, Is.EqualTo(350));
            Assert.That(updated.PriceRange!.Mode, Is.EqualTo(Wire.ManualCheckPriceRangeModeEnum.Below));
            Assert.That(updated.PriceRange.MinimumPriceMinorUnits, Is.Null);
            Assert.That(updated.PriceRange.MaximumPriceMinorUnits, Is.EqualTo(275));
            Assert.That(stored.PriceRangeMode, Is.EqualTo(ManualCheckPriceRangeModeEnum.Below));
            Assert.That(stored.MinimumPriceMinorUnits, Is.Null);
            Assert.That(stored.MaximumPriceMinorUnits, Is.EqualTo(275));
        });
    }

    [TestCase(ManualCheckPriceRangeModeEnum.Above, null, null)]
    [TestCase(ManualCheckPriceRangeModeEnum.Above, 100, 200)]
    [TestCase(ManualCheckPriceRangeModeEnum.Between, 200, 100)]
    [TestCase(ManualCheckPriceRangeModeEnum.Below, 100, 200)]
    [TestCase(ManualCheckPriceRangeModeEnum.Below, null, -1)]
    public async Task CreatePresetAsync_InvalidPriceRange_RejectsRequest(
        ManualCheckPriceRangeModeEnum mode,
        long? minimum,
        long? maximum)
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Invalid price");
        input.PriceRange = new ManualCheckPriceRangeDto
        {
            Mode = (Wire.ManualCheckPriceRangeModeEnum)mode,
            MinimumPriceMinorUnits = minimum,
            MaximumPriceMinorUnits = maximum
        };

        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(input, CancellationToken.None));

        Assert.That(exception!.StatusCode, Is.EqualTo(400));
    }

    [Test]
    public async Task PresetItemGroup_CreateListUpdateAndClear_ValidatesGameAndOrdersUngroupedLast()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        database.Context.ItemGroups.Add(new ItemGroup
        {
            Id = 3,
            GameId = 1,
            Name = "Other owner",
            UserId = "other-user"
        });
        database.Context.SaveChanges();
        var groupedInput = PresetInput("Zeta grouped");
        groupedInput.ItemGroupId = 1;
        groupedInput.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.AndNot,
            NameContains = "cannot trade"
        });
        var ungroupedInput = PresetInput("Alpha ungrouped");

        var grouped = await service.CreatePresetAsync(groupedInput, CancellationToken.None);
        var ungrouped = await service.CreatePresetAsync(ungroupedInput, CancellationToken.None);
        var invalidInput = PresetInput("Wrong game group");
        invalidInput.ItemGroupId = 2;
        var invalid = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(invalidInput, CancellationToken.None));
        var wrongOwnerInput = PresetInput("Wrong owner group");
        wrongOwnerInput.ItemGroupId = 3;
        var wrongOwner = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(wrongOwnerInput, CancellationToken.None));
        var visible = await service.GetPresetsAsync(gameId: 1, CancellationToken.None);
        var clearInput = PresetInput(grouped.Name);
        var cleared = await service.UpdatePresetAsync(grouped.Id, clearInput, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(grouped.ItemGroupId, Is.EqualTo(1));
            Assert.That(grouped.ItemGroupName, Is.EqualTo("Priority"));
            Assert.That(ungrouped.ItemGroupId, Is.Null);
            Assert.That(visible.Select(x => x.Id), Is.EqualTo(new[] { grouped.Id, ungrouped.Id }));
            Assert.That(visible[0].GameUrlIds, Is.EqualTo(new long[] { 1 }));
            Assert.That(visible[0].Criteria, Has.Count.EqualTo(2));
            Assert.That(visible[0].Criteria[1].NameContains, Is.EqualTo("cannot trade"));
            Assert.That(visible[0].Criteria[1].ConditionOperatorName, Is.Not.Empty);
            Assert.That(visible[1].Criteria, Has.Count.EqualTo(1));
            Assert.That(visible[^1].ItemGroupId, Is.Null);
            Assert.That(invalid!.StatusCode, Is.EqualTo(400));
            Assert.That(wrongOwner!.StatusCode, Is.EqualTo(400));
            Assert.That(cleared.ItemGroupId, Is.Null);
            Assert.That(database.Context.ManualCheckPresets.Single(x => x.Id == grouped.Id).ItemGroupId, Is.Null);
        });
    }

    [Test]
    public async Task GroupedPreset_CreateAndUpdate_PreservesMarkersAndOrder()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Grouped");
        input.Criteria =
        [
            new ManualCheckCriterionDto { ValueContains = "A" },
            new ManualCheckCriterionDto
            {
                ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.And,
                OpenGroupCount = 1,
                ValueContains = "B"
            },
            new ManualCheckCriterionDto
            {
                ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.Or,
                CloseGroupCount = 1,
                ValueContains = "C"
            }
        ];

        var created = await service.CreatePresetAsync(input, CancellationToken.None);
        created.Criteria[1].OpenGroupCount = 2;
        created.Criteria[2].CloseGroupCount = 2;
        created.Criteria[2].ValueContains = "Updated C";
        var updated = await service.UpdatePresetAsync(created.Id, new ManualCheckPresetWriteDto
        {
            GameId = created.GameId,
            GameUrlIds = created.GameUrlIds,
            Name = created.Name,
            ListingLimit = created.ListingLimit,
            Criteria = created.Criteria
        }, CancellationToken.None);
        var stored = database.Context.ManualCheckCriteria
            .Where(x => x.ManualCheckPresetId == created.Id)
            .OrderBy(x => x.SortOrder)
            .ToList();

        Assert.Multiple(() =>
        {
            Assert.That(updated.Criteria.Select(x => x.ValueContains), Is.EqualTo(new[] { "A", "B", "Updated C" }));
            Assert.That(updated.Criteria.Select(x => x.OpenGroupCount), Is.EqualTo(new[] { 0, 2, 0 }));
            Assert.That(updated.Criteria.Select(x => x.CloseGroupCount), Is.EqualTo(new[] { 0, 0, 2 }));
            Assert.That(stored.Select(x => x.SortOrder), Is.EqualTo(new[] { 0, 1, 2 }));
            Assert.That(stored[1].OpenGroupCount, Is.EqualTo(2));
            Assert.That(stored[2].CloseGroupCount, Is.EqualTo(2));
        });
    }

    [Test]
    public async Task CreatePresetAsync_CriteriaBoundaries_AcceptsFiftyAndRejectsFiftyOne()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var acceptedInput = PresetInput("Fifty criteria");
        for (var index = 1; index < 50; index++)
        {
            acceptedInput.Criteria.Add(new ManualCheckCriterionDto
            {
                ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.Or,
                ValueContains = $"Value {index}"
            });
        }

        var created = await service.CreatePresetAsync(acceptedInput, CancellationToken.None);
        var rejectedInput = PresetInput("Fifty-one criteria");
        for (var index = 1; index < 51; index++)
        {
            rejectedInput.Criteria.Add(new ManualCheckCriterionDto
            {
                ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.Or,
                ValueContains = $"Value {index}"
            });
        }

        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(rejectedInput, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(created.Criteria, Has.Count.EqualTo(50));
            Assert.That(exception!.StatusCode, Is.EqualTo(400));
            Assert.That(exception.Message, Does.Contain("between 1 and 50 criteria"));
        });
    }

    [TestCase("negative")]
    [TestCase("premature")]
    [TestCase("excessive")]
    [TestCase("unclosed")]
    public async Task CreatePresetAsync_MalformedGrouping_RejectsRequest(string scenario)
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput($"Malformed {scenario}");
        input.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.And,
            ValueContains = "Second"
        });

        switch (scenario)
        {
            case "negative":
                input.Criteria[0].OpenGroupCount = -1;
                break;
            case "premature":
                input.Criteria[0].CloseGroupCount = 1;
                break;
            case "excessive":
                input.Criteria[0].OpenGroupCount = 25;
                input.Criteria[0].CloseGroupCount = 25;
                input.Criteria[1].OpenGroupCount = 1;
                input.Criteria[1].CloseGroupCount = 1;
                break;
            case "unclosed":
                input.Criteria[0].OpenGroupCount = 1;
                break;
        }

        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(input, CancellationToken.None));

        Assert.That(exception!.StatusCode, Is.EqualTo(400));
    }

    [Test]
    public async Task CreatePresetAsync_MissingOperatorOrPartialCooldown_RejectsRequest()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var missingOperator = PresetInput("Missing operator");
        missingOperator.Criteria.Add(new ManualCheckCriterionDto { ValueContains = "Second" });
        var unsupportedOperator = PresetInput("Unsupported operator");
        unsupportedOperator.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = 999,
            ValueContains = "Second"
        });
        var partialCooldown = PresetInput("Partial cooldown");
        partialCooldown.CooldownMinutes = 1;

        var operatorException = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(missingOperator, CancellationToken.None));
        var unsupportedOperatorException = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(unsupportedOperator, CancellationToken.None));
        var cooldownException = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(partialCooldown, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(operatorException!.StatusCode, Is.EqualTo(400));
            Assert.That(operatorException.Message, Does.Contain("requires a supported condition operator"));
            Assert.That(unsupportedOperatorException!.StatusCode, Is.EqualTo(400));
            Assert.That(cooldownException!.StatusCode, Is.EqualTo(400));
            Assert.That(cooldownException.Message, Does.Contain("both be provided"));
        });
    }

    [Test]
    public async Task CreatePresetAsync_CooldownBoundaries_AcceptsZeroAndRejectsSixty()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var zeroCooldown = PresetInput("Zero cooldown");
        zeroCooldown.CooldownMinutes = 0;
        zeroCooldown.CooldownSeconds = 0;
        var invalidCooldown = PresetInput("Invalid cooldown");
        invalidCooldown.CooldownMinutes = 0;
        invalidCooldown.CooldownSeconds = 60;

        var created = await service.CreatePresetAsync(zeroCooldown, CancellationToken.None);
        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(invalidCooldown, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(created.CooldownMinutes, Is.Zero);
            Assert.That(created.CooldownSeconds, Is.Zero);
            Assert.That(exception!.StatusCode, Is.EqualTo(400));
            Assert.That(exception.Message, Does.Contain("between 0 and 59"));
        });
    }

    [Test]
    public async Task CreateRunValidatesManualBatchSourceAndSnapshotsProductUrls()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Check"), CancellationToken.None);

        source.ScrapingModeId = (long)ScrapingModeEnum.Batch;
        database.Context.SaveChanges();
        var invalid = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, null, CancellationToken.None));
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        database.Context.SaveChanges();

        var run = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, true, null, CancellationToken.None);
        var detail = await service.GetRunAsync(run.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(invalid!.StatusCode, Is.EqualTo(400));
            Assert.That(run.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Queued));
            Assert.That(detail!.Setup.Products, Has.Count.EqualTo(1));
            Assert.That(detail.Setup.ListingLimit, Is.EqualTo(10));
            Assert.That(detail.Setup.CooldownMinutes, Is.Null);
            Assert.That(detail.Setup.BypassCache, Is.True);
            Assert.That(detail.Setup.Products[0].FullUrl, Is.EqualTo(
                "https://steamcommunity.com/market/listings/440/Rocket%20Launcher"));
        });
    }

    [Test]
    public async Task RerunReusesCriteriaSnapshotAndUsesCurrentlyActiveProducts()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var presetInput = PresetInput("Snapshot");
        presetInput.ListingLimit = 37;
        presetInput.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.And,
            OpenGroupCount = 1,
            ValueContains = "Tradable"
        });
        presetInput.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.Or,
            CloseGroupCount = 1,
            ValueContains = "Craftable"
        });
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, presetInput, CancellationToken.None);
        var original = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, true, null, CancellationToken.None);

        presetInput.ListingLimit = 5;
        await service.UpdateGlobalPresetAsync(TestDb.TestUserId, preset.Id, presetInput, CancellationToken.None);

        database.Context.Products.Add(new Product
        {
            Id = 3,
            GameId = 1,
            Name = "New Item",
            IsActive = true,
            UserId = null
        });
        database.Context.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = 3 });
        database.Context.SaveChanges();

        var rerun = await service.RerunAsync(original.Id, false, CancellationToken.None);
        var originalDetail = await service.GetRunAsync(original.Id, CancellationToken.None);
        var rerunDetail = await service.GetRunAsync(rerun.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(originalDetail!.Setup.Products, Has.Count.EqualTo(1));
            Assert.That(rerunDetail!.Setup.Products, Has.Count.EqualTo(2));
            Assert.That(rerunDetail.Setup.ListingLimit, Is.EqualTo(37));
            Assert.That(rerunDetail.Setup.BypassCache, Is.False);
            Assert.That(rerunDetail.Setup.Criteria[0].ValueContains, Is.EqualTo("Mean Green"));
            Assert.That(rerunDetail.Setup.Criteria[1].OpenGroupCount, Is.EqualTo(1));
            Assert.That(rerunDetail.Setup.Criteria[2].CloseGroupCount, Is.EqualTo(1));
            Assert.That(rerunDetail.Setup.Products.Select(x => x.ProductName), Does.Contain("New Item"));
        });
    }

    [Test]
    public async Task Rerun_OldSnapshotWithoutListingLimit_UsesTopTen()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var presetInput = PresetInput("Legacy snapshot");
        presetInput.ListingLimit = 37;
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, presetInput, CancellationToken.None);
        var original = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, null, CancellationToken.None);

        var originalRow = database.Context.ManualCheckRuns.Single(x => x.Id == original.Id);
        var legacySetup = JObject.Parse(originalRow.SetupJson);
        legacySetup.Remove(nameof(ManualCheckSetupDto.ListingLimit));
        originalRow.SetupJson = legacySetup.ToString();
        database.Context.SaveChanges();

        var rerun = await service.RerunAsync(original.Id, false, CancellationToken.None);
        var rerunDetail = await service.GetRunAsync(rerun.Id, CancellationToken.None);

        Assert.That(rerunDetail!.Setup.ListingLimit, Is.EqualTo(10));
    }

    [Test]
    public async Task Rerun_LegacyAllSnapshot_TranslatesToAndOperators()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Legacy operators");
        input.Criteria.Add(new ManualCheckCriterionDto
        {
            ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.Or,
            NameContains = "attribute"
        });
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, input, CancellationToken.None);
        var original = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, null, CancellationToken.None);
        var originalRow = database.Context.ManualCheckRuns.Single(x => x.Id == original.Id);
        var legacySetup = JObject.Parse(originalRow.SetupJson);
        legacySetup["MatchMode"] = "All";
        foreach (var criterion in legacySetup[nameof(ManualCheckSetupDto.Criteria)]!.Children<JObject>())
        {
            criterion.Remove(nameof(ManualCheckCriterionDto.ConditionOperatorId));
            criterion.Remove(nameof(ManualCheckCriterionDto.ConditionOperatorName));
            criterion.Remove(nameof(ManualCheckCriterionDto.OpenGroupCount));
            criterion.Remove(nameof(ManualCheckCriterionDto.CloseGroupCount));
        }
        originalRow.SetupJson = legacySetup.ToString();
        database.Context.SaveChanges();

        var rerun = await service.RerunAsync(original.Id, false, CancellationToken.None);
        var detail = await service.GetRunAsync(rerun.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(detail!.Setup.Criteria[0].ConditionOperatorId, Is.Null);
            Assert.That(detail.Setup.Criteria[1].ConditionOperatorId, Is.EqualTo((long)ManualCheckConditionOperatorEnum.And));
            Assert.That(detail.Setup.Criteria[1].ConditionOperatorName, Is.EqualTo("AND"));
            Assert.That(detail.Setup.Criteria.Select(x => x.OpenGroupCount), Is.All.EqualTo(0));
            Assert.That(detail.Setup.Criteria.Select(x => x.CloseGroupCount), Is.All.EqualTo(0));
        });
    }

    [Test]
    public async Task CreateRunAsync_SelectedProducts_ValidatesScopeAndPreservesOrderForRerun()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.Products.Add(new Product
        {
            Id = 3,
            GameId = 1,
            Name = "Second Item",
            IsActive = true,
            UserId = TestDb.TestUserId
        });
        database.Context.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = 3 });
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, PresetInput("Selected"), CancellationToken.None);

        var run = await service.CreateRunAsync(
            TestDb.TestUserId,
            source.Id,
            preset.Id,
            null,
            false,
            [3, 1, 3],
            CancellationToken.None);
        var detail = await service.GetRunAsync(run.Id, CancellationToken.None);

        database.Context.Products.Add(new Product
        {
            Id = 4,
            GameId = 1,
            Name = "Later Item",
            IsActive = true,
            UserId = null
        });
        database.Context.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = 4 });
        database.Context.SaveChanges();
        var rerun = await service.RerunAsync(run.Id, false, CancellationToken.None);
        var rerunDetail = await service.GetRunAsync(rerun.Id, CancellationToken.None);

        var empty = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, [], CancellationToken.None));
        var unrelated = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, [999], CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(detail!.Setup.RequestedProductIds, Is.EqualTo(new long[] { 3, 1 }));
            Assert.That(detail.Setup.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 3, 1 }));
            Assert.That(rerunDetail!.Setup.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 3, 1 }));
            Assert.That(rerunDetail.Setup.Products.Select(x => x.ProductId), Does.Not.Contain(4));
            Assert.That(empty!.StatusCode, Is.EqualTo(400));
            Assert.That(unrelated!.StatusCode, Is.EqualTo(400));
        });
    }

    [Test]
    public async Task CreateRunAsync_PresetCombination_ResolvesOverridesAndFreezesGroupedSnapshot()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var firstInput = PresetInput("Paints");
        firstInput.Criteria =
        [
            new ManualCheckCriterionDto
            {
                OpenGroupCount = 1,
                ValueContains = "Mean Green"
            },
            new ManualCheckCriterionDto
            {
                ConditionOperatorId = (long)ManualCheckConditionOperatorEnum.And,
                CloseGroupCount = 1,
                ValueContains = "Tradable"
            }
        ];
        var first = await service.CreatePresetAsync(firstInput, CancellationToken.None);
        var second = await service.CreatePresetAsync(PresetInput("Effects"), CancellationToken.None);
        var combination = new ManualCheckPresetCombinationWriteDto
        {
            ListingLimit = 20,
            PriceRange = new ManualCheckPriceRangeDto
            {
                Mode = Wire.ManualCheckPriceRangeModeEnum.Above,
                MinimumPriceMinorUnits = 500
            },
            CooldownMinutes = 1,
            CooldownSeconds = 5,
            Terms =
            [
                new ManualCheckPresetCombinationTermWriteDto { PresetId = first.Id },
                new ManualCheckPresetCombinationTermWriteDto
                {
                    PresetId = second.Id,
                    Operator = Wire.ManualCheckPresetCombinationOperatorEnum.Or
                }
            ]
        };

        var run = await service.CreateRunAsync(
            TestDb.TestUserId,
            source.Id,
            null,
            combination,
            false,
            null,
            CancellationToken.None);
        var detail = await service.GetRunAsync(run.Id, CancellationToken.None);
        var row = database.Context.ManualCheckRuns.Single(x => x.Id == run.Id);
        firstInput.Criteria[0].ValueContains = "Changed after the original run";
        await service.UpdatePresetAsync(first.Id, firstInput, CancellationToken.None);
        var rerun = await service.RerunAsync(run.Id, true, CancellationToken.None);
        var rerunDetail = await service.GetRunAsync(rerun.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(row.ManualCheckPresetId, Is.Null);
            Assert.That(row.PresetName, Is.EqualTo("(Paints) OR (Effects)"));
            Assert.That(detail!.Setup.ListingLimit, Is.EqualTo(20));
            Assert.That(detail.Setup.PriceRange!.Mode, Is.EqualTo(Wire.ManualCheckPriceRangeModeEnum.Above));
            Assert.That(detail.Setup.PriceRange.MinimumPriceMinorUnits, Is.EqualTo(500));
            Assert.That(detail.Setup.CooldownMinutes, Is.EqualTo(1));
            Assert.That(detail.Setup.CooldownSeconds, Is.EqualTo(5));
            Assert.That(detail.Setup.PresetCombination!.Terms.Select(x => x.PresetName), Is.EqualTo(new[] { "Paints", "Effects" }));
            Assert.That(detail.Setup.Criteria.Select(x => x.OpenGroupCount), Is.EqualTo(new[] { 2, 0, 1 }));
            Assert.That(detail.Setup.Criteria.Select(x => x.CloseGroupCount), Is.EqualTo(new[] { 0, 2, 1 }));
            Assert.That(detail.Setup.Criteria[2].ConditionOperatorId, Is.EqualTo((long)ManualCheckConditionOperatorEnum.Or));
            Assert.That(rerunDetail!.Setup.PresetCombination!.Terms.Select(x => x.PresetName), Is.EqualTo(new[] { "Paints", "Effects" }));
            Assert.That(rerunDetail.Setup.PriceRange!.MinimumPriceMinorUnits, Is.EqualTo(500));
            Assert.That(rerunDetail.Setup.Criteria[0].ValueContains, Is.EqualTo("Mean Green"));
        });
    }

    [Test]
    public async Task CreateRunAsync_PresetCombination_RejectsMalformedMissingAndUnownedPresets()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.Games.Add(new Game
        {
            Id = 3,
            Name = "Other Game",
            BaseUrl = "https://steam.example/other",
            PageUrl = "https://steam.example/app/3",
            InternalId = 30,
            IsActive = true,
            UserId = "other-user"
        });
        database.Context.ManualCheckPresets.Add(new ManualCheckPreset
        {
            Id = 99,
            GameId = 3,
            Name = "Other preset",
            ListingLimit = 10,
            UserId = "other-user",
            Criteria =
            [
                new ManualCheckCriterion { SortOrder = 0, ValueContains = "Other" }
            ],
            CreatedAtUtc = DateTime.UtcNow,
            UpdatedAtUtc = DateTime.UtcNow
        });
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var first = await service.CreatePresetAsync(PresetInput("First"), CancellationToken.None);
        var second = await service.CreatePresetAsync(PresetInput("Second"), CancellationToken.None);

        var duplicate = Combination(first.Id, first.Id);
        var invalidOperator = Combination(first.Id, second.Id);
        invalidOperator.Terms[1].Operator = (Wire.ManualCheckPresetCombinationOperatorEnum)999;
        var missing = Combination(first.Id, 404);
        var unowned = Combination(first.Id, 99);

        var duplicateError = await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.CreateRunAsync(
            TestDb.TestUserId, source.Id, null, duplicate, false, null, CancellationToken.None));
        var operatorError = await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.CreateRunAsync(
            TestDb.TestUserId, source.Id, null, invalidOperator, false, null, CancellationToken.None));
        var missingError = await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.CreateRunAsync(
            TestDb.TestUserId, source.Id, null, missing, false, null, CancellationToken.None));
        var unownedError = await Assert.ThrowsAsync<ManualCheckRequestException>(() => service.CreateRunAsync(
            TestDb.TestUserId, source.Id, null, unowned, false, null, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(duplicateError!.StatusCode, Is.EqualTo(400));
            Assert.That(operatorError!.StatusCode, Is.EqualTo(400));
            Assert.That(missingError!.StatusCode, Is.EqualTo(404));
            Assert.That(unownedError!.StatusCode, Is.EqualTo(404));
            Assert.That(database.Context.ManualCheckRuns, Is.Empty);
        });
    }

    [Test]
    public async Task Rerun_MalformedHistoricalGrouping_RejectsRequest()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, PresetInput("Malformed snapshot"), CancellationToken.None);
        var original = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, null, CancellationToken.None);
        var row = database.Context.ManualCheckRuns.Single(x => x.Id == original.Id);
        var setup = JObject.Parse(row.SetupJson);
        var firstCriterion = setup[nameof(ManualCheckSetupDto.Criteria)]!.Children<JObject>().First();
        firstCriterion[nameof(ManualCheckCriterionDto.CloseGroupCount)] = 1;
        row.SetupJson = setup.ToString();
        database.Context.SaveChanges();

        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.RerunAsync(original.Id, false, CancellationToken.None));

        Assert.That(exception!.StatusCode, Is.EqualTo(400));
    }

    [Test]
    public async Task CreatePresetAsync_ListingLimitIsNotPositive_RejectsRequest()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var input = PresetInput("Invalid limit");
        input.ListingLimit = 0;

        var exception = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.CreatePresetAsync(input, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(exception!.StatusCode, Is.EqualTo(400));
            Assert.That(exception.Message, Does.Contain("positive whole number"));
        });
    }

    [Test]
    public async Task CancelStopsRunningRunAndKeepsItsLatestProgressTrace()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Cancelable"), CancellationToken.None);
        var run = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, null, CancellationToken.None);
        await service.MarkRunningAndGetRunAsync(run.Id, CancellationToken.None);
        var results = new ManualCheckRunResultsDto
        {
            ProductTraces =
            [
                new ManualCheckProductTraceDto
                {
                    ProductId = 1,
                    ProductName = "Rocket Launcher",
                    SteamApiResultJson = "{\"success\":true}"
                }
            ],
            Errors =
            [
                new ManualCheckProductErrorDto
                {
                    ProductId = 1,
                    ProductName = "Rocket Launcher",
                    Error = "Steam returned HTML."
                }
            ]
        };
        await service.UpdateProgressAsync(run.Id, 1, 0, 1, results, CancellationToken.None);

        var canceled = await service.CancelAsync(run.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(canceled.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Canceled));
            Assert.That(canceled.CheckedProducts, Is.EqualTo(1));
            Assert.That(canceled.Results.ProductTraces, Has.Count.EqualTo(1));
            Assert.That(canceled.Results.ProductTraces[0].SteamApiResultJson, Does.Contain("success"));
            Assert.That(canceled.Results.Errors, Has.Count.EqualTo(1));
            Assert.That(canceled.ErrorText, Does.Contain("Canceled by the user after checking 1 of 1 products."));
            Assert.That(canceled.CompletedAtUtc, Is.Not.Null);
        });
    }

    [Test]
    public async Task PauseAndContinue_PersistsProgressAndResumesTheSameRun()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.Products.Add(new Product
        {
            Id = 3,
            GameId = 1,
            Name = "Second Item",
            IsActive = true,
            UserId = TestDb.TestUserId
        });
        database.Context.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = 3 });
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreateGlobalPresetAsync(TestDb.TestUserId, PresetInput("Pausable"), CancellationToken.None);
        var run = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, [1, 3], CancellationToken.None);
        await service.MarkRunningAndGetRunAsync(run.Id, CancellationToken.None);

        var pauseRequested = await service.PauseAsync(run.Id, CancellationToken.None);
        var results = new ManualCheckRunResultsDto
        {
            ProductTraces =
            [
                new ManualCheckProductTraceDto
                {
                    ProductId = 1,
                    ProductName = "Rocket Launcher",
                    MatchEvaluated = true
                }
            ]
        };
        var progressStatus = await service.UpdateProgressAsync(
            run.Id,
            1,
            0,
            0,
            results,
            CancellationToken.None);
        var continued = await service.ContinueAsync(run.Id, false, CancellationToken.None);
        var resumed = await service.MarkRunningAndGetRunAsync(run.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(pauseRequested.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.PauseRequested));
            Assert.That(progressStatus, Is.EqualTo(ManualCheckRunStatusEnum.Paused));
            Assert.That(continued.Id, Is.EqualTo(run.Id));
            Assert.That(continued.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Queued));
            Assert.That(resumed!.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Running));
            Assert.That(resumed.CheckedProducts, Is.EqualTo(1));
            Assert.That(resumed.Results.ProductTraces, Has.Count.EqualTo(1));
        });
    }

    [Test]
    public async Task PauseAsync_QueuedRunCanBeCanceledAndLastProductCompletesInsteadOfPausing()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Queued pause"), CancellationToken.None);
        var queuedRun = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, [1], CancellationToken.None);

        var paused = await service.PauseAsync(queuedRun.Id, CancellationToken.None);
        var canceled = await service.CancelAsync(queuedRun.Id, CancellationToken.None);

        var finalRun = await service.CreateRunAsync(TestDb.TestUserId, source.Id, preset.Id, null, false, [1], CancellationToken.None);
        await service.MarkRunningAndGetRunAsync(finalRun.Id, CancellationToken.None);
        await service.PauseAsync(finalRun.Id, CancellationToken.None);
        var finalStatus = await service.UpdateProgressAsync(
            finalRun.Id,
            1,
            0,
            0,
            new ManualCheckRunResultsDto(),
            CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(paused.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
            Assert.That(canceled.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Canceled));
            Assert.That(finalStatus, Is.EqualTo(ManualCheckRunStatusEnum.Running));
        });
    }

    [Test]
    public async Task GetRun_OldResultsWithoutProductTraces_ReturnsAnEmptyTraceList()
    {
        using var database = TestDb.CreateSeededDatabase();
        var row = Run(99, ManualCheckRunStatusEnum.Succeeded);
        row.ResultsJson = "{\"Matches\":[],\"Errors\":[]}";
        database.Context.ManualCheckRuns.Add(row);
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);

        var detail = await service.GetRunAsync(row.Id, CancellationToken.None);

        Assert.That(detail!.Results.ProductTraces, Is.Empty);
    }

    [Test]
    public async Task GetRun_CompletedTimestamps_ReturnsExecutionDuration()
    {
        using var database = TestDb.CreateSeededDatabase();
        var row = Run(100, ManualCheckRunStatusEnum.Succeeded);
        row.StartedAtUtc = new DateTime(2026, 8, 19, 10, 0, 0, DateTimeKind.Utc);
        row.CompletedAtUtc = row.StartedAtUtc.Value.AddMilliseconds(4321);
        database.Context.ManualCheckRuns.Add(row);
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);

        var detail = await service.GetRunAsync(row.Id, CancellationToken.None);

        Assert.That(detail!.DurationMilliseconds, Is.EqualTo(4321));
    }

    [Test]
    public async Task Duration_ExcludesRepeatedPausedIntervalsAndCountsPauseRequestedWork()
    {
        using var database = TestDb.CreateSeededDatabase();
        var startedAt = new DateTimeOffset(2026, 10, 2, 8, 0, 0, TimeSpan.Zero);
        var clock = new MutableTimeProvider(startedAt);
        var row = Run(101, ManualCheckRunStatusEnum.Running);
        row.StartedAtUtc = startedAt.UtcDateTime;
        database.Context.ManualCheckRuns.Add(row);
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory, clock);

        clock.Advance(TimeSpan.FromSeconds(5));
        await service.PauseAsync(row.Id, CancellationToken.None);
        clock.Advance(TimeSpan.FromSeconds(2));
        await service.MarkPausedAsync(row.Id, CancellationToken.None);
        var firstPause = await service.GetRunAsync(row.Id, CancellationToken.None);
        clock.Advance(TimeSpan.FromSeconds(10));
        var stillPaused = await service.GetRunAsync(row.Id, CancellationToken.None);
        await service.ContinueAsync(row.Id, true, CancellationToken.None);
        await service.MarkRunningAndGetRunAsync(row.Id, CancellationToken.None);
        clock.Advance(TimeSpan.FromSeconds(3));
        await service.PauseAsync(row.Id, CancellationToken.None);
        clock.Advance(TimeSpan.FromSeconds(1));
        await service.MarkPausedAsync(row.Id, CancellationToken.None);
        clock.Advance(TimeSpan.FromSeconds(5));
        var canceled = await service.CancelAsync(row.Id, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(firstPause!.DurationMilliseconds, Is.EqualTo(7000));
            Assert.That(stillPaused!.DurationMilliseconds, Is.EqualTo(7000));
            Assert.That(canceled.DurationMilliseconds, Is.EqualTo(11000));
        });
    }

    [Test]
    public async Task UpdateListingLimit_RejectsQueuedRunAndDoesNotModifyPreset()
    {
        using var database = TestDb.CreateSeededDatabase();
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);
        var preset = await service.CreatePresetAsync(PresetInput("Editable limit"), CancellationToken.None);
        var run = await service.CreateRunAsync(
            TestDb.TestUserId, source.Id, preset.Id, null, false, [1], CancellationToken.None);

        var notPaused = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.UpdateListingLimitAsync(run.Id, 20, CancellationToken.None));
        await service.PauseAsync(run.Id, CancellationToken.None);
        var updated = await service.UpdateListingLimitAsync(run.Id, 20, CancellationToken.None);
        var invalid = await Assert.ThrowsAsync<ManualCheckRequestException>(() =>
            service.UpdateListingLimitAsync(run.Id, 0, CancellationToken.None));
        var storedPreset = database.Context.ManualCheckPresets.Single(x => x.Id == preset.Id);

        Assert.Multiple(() =>
        {
            Assert.That(notPaused!.StatusCode, Is.EqualTo(409));
            Assert.That(invalid!.StatusCode, Is.EqualTo(400));
            Assert.That(updated.Setup.ListingLimit, Is.EqualTo(20));
            Assert.That(storedPreset.ListingLimit, Is.EqualTo(10));
        });
    }

    [Test]
    public async Task StartupReconciliationPausesQueuedAndRunningJobsForRecovery()
    {
        using var database = TestDb.CreateSeededDatabase();
        database.Context.ManualCheckRuns.AddRange(
            Run(1, ManualCheckRunStatusEnum.Queued),
            Run(2, ManualCheckRunStatusEnum.Running),
            Run(3, ManualCheckRunStatusEnum.Succeeded),
            Run(4, ManualCheckRunStatusEnum.PauseRequested),
            Run(5, ManualCheckRunStatusEnum.Paused));
        database.Context.SaveChanges();
        var service = new ManualCheckDataService(database.Factory);

        await service.MarkInterruptedRunsFailedAsync(CancellationToken.None);

        var runs = await service.GetRunsAsync(null, 100, CancellationToken.None);
        Assert.Multiple(() =>
        {
            Assert.That(runs.Single(x => x.Id == 1).Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
            Assert.That(runs.Single(x => x.Id == 2).Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
            Assert.That(runs.Single(x => x.Id == 3).Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Succeeded));
            Assert.That(runs.Single(x => x.Id == 4).Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
            Assert.That(runs.Single(x => x.Id == 5).Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
            Assert.That(runs.Single(x => x.Id == 1).PauseReason, Is.EqualTo(Wire.AutomationPauseReasonEnum.SystemRecovery));
        });
    }

    [Test]
    public async Task GetRunHistoryAsync_FiltersByOwnerGameAndDatesBeforePaging()
    {
        using var database = TestDb.CreateSeededDatabase();
        var date = new DateTime(2026, 8, 15, 0, 0, 0, DateTimeKind.Utc);
        var rows = Enumerable.Range(1, 41).Select(id =>
        {
            var row = Run(id, ManualCheckRunStatusEnum.Succeeded);
            row.UserId = TestDb.TestUserId;
            row.Date = date;
            return row;
        }).ToList();
        rows[0].Date = date.AddHours(23);
        rows[1].Date = date.AddTicks(-1);
        rows[2].Date = date.AddDays(1);
        rows[3].UserId = "other-user";
        rows[4].GameId = 2;
        database.Context.ManualCheckRuns.AddRange(rows);
        await database.Context.SaveChangesAsync();
        var service = new ManualCheckDataService(database.Factory);
        var request = new ManualCheckHistoryPageQuery
        {
            GameId = 1,
            FromUtc = date,
            ToUtcExclusive = date.AddDays(1)
        };

        var first = await service.GetRunHistoryAsync(TestDb.TestUserId, request, CancellationToken.None);
        var second = await service.GetRunHistoryAsync(TestDb.TestUserId, request with { PageNumber = 2 }, CancellationToken.None);
        var last = await service.GetRunHistoryAsync(TestDb.TestUserId, request with { PageNumber = 999 }, CancellationToken.None);
        var empty = await service.GetRunHistoryAsync(TestDb.TestUserId, request with { GameId = 999 }, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(first.PageSize, Is.EqualTo(20));
            Assert.That(first.TotalCount, Is.EqualTo(37));
            Assert.That(first.TotalPages, Is.EqualTo(2));
            Assert.That(first.Items.Select(x => x.Id), Is.EqualTo(new long[] { 1 }.Concat(Enumerable.Range(23, 19).Reverse().Select(x => (long)x))));
            Assert.That(second.Items.Select(x => x.Id), Is.EqualTo(Enumerable.Range(6, 17).Reverse().Select(x => (long)x)));
            Assert.That(last.PageNumber, Is.EqualTo(2));
            Assert.That(last.Items.Select(x => x.Id), Is.EqualTo(second.Items.Select(x => x.Id)));
            Assert.That(empty.Items, Is.Empty);
            Assert.That(empty.TotalCount, Is.Zero);
            Assert.That(empty.PageNumber, Is.EqualTo(1));
        });
    }

    [Test]
    public async Task GetRunHistoryAsync_EmitsCorrelatedTimingSpansWithSafeMetadata()
    {
        using var database = TestDb.CreateSeededDatabase();
        var row = Run(1, ManualCheckRunStatusEnum.Succeeded);
        row.UserId = TestDb.TestUserId;
        database.Context.ManualCheckRuns.Add(row);
        await database.Context.SaveChangesAsync();
        var service = new ManualCheckDataService(database.Factory);
        var activities = new List<Activity>();
        using var listener = ListenToHistoryActivities(activities);

        using var requestActivity = new Activity("test.http").Start();
        var page = await service.GetRunHistoryAsync(TestDb.TestUserId, new ManualCheckHistoryPageQuery
        {
            PageNumber = 2,
            GameId = 1,
            FromUtc = new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero)
        }, CancellationToken.None);

        var history = activities.Single(x => x.OperationName == "manual-check.history");
        var children = activities.Where(x => x.ParentSpanId == history.SpanId).ToArray();
        Assert.Multiple(() =>
        {
            Assert.That(history.ParentSpanId, Is.EqualTo(requestActivity.SpanId));
            Assert.That(children.Select(x => x.OperationName), Is.EquivalentTo(new[]
            {
                "manual-check.history.count",
                "manual-check.history.fetch-page",
                "manual-check.history.map-summaries"
            }));
            Assert.That(children.All(x => x.TraceId == history.TraceId), Is.True);
            Assert.That(history.GetTagItem("steamapp.outcome"), Is.EqualTo(SteamAppTelemetry.SuccessOutcome));
            Assert.That(history.GetTagItem("steamapp.history.requested_page"), Is.EqualTo(2));
            Assert.That(history.GetTagItem("steamapp.history.page_number"), Is.EqualTo(page.PageNumber));
            Assert.That(history.GetTagItem("steamapp.history.page_size"), Is.EqualTo(20));
            Assert.That(history.GetTagItem("steamapp.history.total_count"), Is.EqualTo(1));
            Assert.That(history.GetTagItem("steamapp.history.rows_returned"), Is.EqualTo(1));
            Assert.That(history.GetTagItem("steamapp.history.game_filter"), Is.EqualTo(true));
            Assert.That(history.GetTagItem("steamapp.history.from_filter"), Is.EqualTo(true));
            Assert.That(history.GetTagItem("steamapp.history.to_filter"), Is.EqualTo(false));
            Assert.That(history.GetTagItem("steamapp.history.provider"), Is.EqualTo("Microsoft.EntityFrameworkCore.InMemory"));
            Assert.That(activities.SelectMany(x => x.TagObjects).Select(x => x.Value), Does.Not.Contain(TestDb.TestUserId));
        });
    }

    [Test]
    public async Task GetRunHistoryAsync_MappingFailure_MarksHistorySpanWithInterruptedStage()
    {
        using var database = TestDb.CreateSeededDatabase();
        var row = Run(1, ManualCheckRunStatusEnum.Succeeded);
        row.UserId = TestDb.TestUserId;
        row.SetupJson = "invalid setup payload";
        database.Context.ManualCheckRuns.Add(row);
        await database.Context.SaveChangesAsync();
        var service = new ManualCheckDataService(database.Factory);
        var activities = new List<Activity>();
        using var listener = ListenToHistoryActivities(activities);

        await Assert.ThrowsAsync<JsonReaderException>(() => service.GetRunHistoryAsync(
            TestDb.TestUserId, new ManualCheckHistoryPageQuery(), CancellationToken.None));

        var history = activities.Single(x => x.OperationName == "manual-check.history");
        Assert.Multiple(() =>
        {
            Assert.That(history.Status, Is.EqualTo(ActivityStatusCode.Error));
            Assert.That(history.GetTagItem("steamapp.outcome"), Is.EqualTo(SteamAppTelemetry.ErrorOutcome));
            Assert.That(history.GetTagItem("steamapp.history.interrupted_stage"), Is.EqualTo("map-summaries"));
            Assert.That(activities.SelectMany(x => x.TagObjects).Select(x => x.Value), Does.Not.Contain(row.SetupJson));
        });
    }

    [Test]
    public async Task GetRunHistoryAsync_CancelledRequest_PreservesCancellationAndMarksHistorySpan()
    {
        using var database = TestDb.CreateSeededDatabase();
        var service = new ManualCheckDataService(database.Factory);
        var activities = new List<Activity>();
        using var listener = ListenToHistoryActivities(activities);

        await Assert.CatchAsync<OperationCanceledException>(() => service.GetRunHistoryAsync(
            TestDb.TestUserId, new ManualCheckHistoryPageQuery(), new CancellationToken(canceled: true)));

        var history = activities.Single(x => x.OperationName == "manual-check.history");
        Assert.Multiple(() =>
        {
            Assert.That(history.GetTagItem("steamapp.outcome"), Is.EqualTo(SteamAppTelemetry.CancelledOutcome));
            Assert.That(history.GetTagItem("steamapp.history.interrupted_stage"), Is.EqualTo("count"));
            Assert.That(history.Status, Is.Not.EqualTo(ActivityStatusCode.Error));
        });
    }

    private static ActivityListener ListenToHistoryActivities(List<Activity> activities)
    {
        var listener = new ActivityListener
        {
            ShouldListenTo = source => source.Name == SteamAppTelemetry.ActivitySourceName,
            Sample = static (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllDataAndRecorded,
            SampleUsingParentId = static (ref ActivityCreationOptions<string> _) => ActivitySamplingResult.AllDataAndRecorded,
            ActivityStopped = activities.Add
        };
        ActivitySource.AddActivityListener(listener);
        return listener;
    }

    private static ManualCheckPresetWriteDto PresetInput(string name)
    {
        return new ManualCheckPresetWriteDto
        {
            GameId = 1,
            GameUrlIds = [1],
            Name = name,
            ListingLimit = 10,
            Criteria =
            [
                new ManualCheckCriterionDto
                {
                    ConditionOperatorId = null,
                    ValueContains = " Mean Green "
                }
            ]
        };
    }

    private static ManualCheckPresetCombinationWriteDto Combination(long firstPresetId, long secondPresetId)
    {
        return new ManualCheckPresetCombinationWriteDto
        {
            ListingLimit = 10,
            Terms =
            [
                new ManualCheckPresetCombinationTermWriteDto { PresetId = firstPresetId },
                new ManualCheckPresetCombinationTermWriteDto
                {
                    PresetId = secondPresetId,
                    Operator = Wire.ManualCheckPresetCombinationOperatorEnum.And
                }
            ]
        };
    }

    private static ManualCheckRun Run(long id, ManualCheckRunStatusEnum status)
    {
        return new ManualCheckRun
        {
            Id = id,
            GameId = 1,
            GameUrlId = 1,
            PresetName = "Historical",
            SetupJson = "{}",
            Status = status,
            Date = DateTime.UtcNow,
            CorrelationId = Guid.NewGuid().ToString("N")
        };
    }

    private static AutomaticQueueBlock QueueBlock(
        int sortOrder,
        Guid blockKey,
        AutomaticQueueBlockWriteDto configuration)
    {
        configuration.Key = blockKey;
        return new AutomaticQueueBlock
        {
            BlockKey = blockKey,
            SortOrder = sortOrder,
            BlockType = (AutomaticQueueBlockTypeEnum)configuration.Type,
            ConfigurationJson = JsonConvert.SerializeObject(configuration)
        };
    }

    private sealed class MutableTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        private DateTimeOffset _current = utcNow;

        public override DateTimeOffset GetUtcNow() => _current;

        public void Advance(TimeSpan duration) => _current = _current.Add(duration);
    }
}
