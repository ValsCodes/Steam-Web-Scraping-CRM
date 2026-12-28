using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Logging.Abstractions;
using Newtonsoft.Json;
using SteamApp.Application.Common.Exceptions;
using SteamApp.Application.DTOs.AutomaticQueue;
using SteamApp.Contracts.AutomaticQueue;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Domain.Entities;
using SteamApp.Domain.Enums;
using SteamApp.Infrastructure.Persistence.Repositories;
using SteamApp.Tests.TestSupport;
using SteamApp.WebAPI.Security;
using SteamApp.WebAPI.Workers;
using Wire = SteamApp.Contracts.Enums;

namespace SteamApp.Tests.Services;

[TestFixture]
public sealed class AutomaticQueueDataServiceTests
{
    [Test]
    public async Task CreateDefinition_NormalizesSavedAndPrivateTemplatesAndSelectedProducts()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Saved"), CancellationToken.None);
        var service = CreateService(database, manualChecks);

        var created = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            new AutomaticQueueWriteDto
            {
                Name = "  Mixed checks  ",
                Blocks =
                [
                    ManualBlock(preset.Id, [1]),
                    new AutomaticQueueBlockWriteDto
                    {
                        Key = Guid.NewGuid(),
                        Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
                        GameUrlId = 1,
                        TemplateMode = Wire.AutomaticQueueTemplateModeEnum.PrivateTemplate,
                        PrivateTemplate = new AutomaticQueuePrivateTemplateDto
                        {
                            Name = "Private",
                            ListingLimit = 20,
                            PriceRange = new ManualCheckPriceRangeDto
                            {
                                Mode = Wire.ManualCheckPriceRangeModeEnum.Below,
                                MaximumPriceMinorUnits = 250
                            },
                            Criteria = [new ManualCheckCriterionDto { ValueContains = "Unusual" }]
                        }
                    }
                ]
            },
            CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(created.Name, Is.EqualTo("Mixed checks"));
            Assert.That(created.Blocks, Has.Count.EqualTo(2));
            Assert.That(created.Blocks[0].PresetName, Is.EqualTo("Saved"));
            Assert.That(created.Blocks[0].ProductIds, Is.EqualTo(new long[] { 1 }));
            Assert.That(created.Blocks[1].PrivateTemplate!.Name, Is.EqualTo("Private"));
            Assert.That(created.Blocks[1].PrivateTemplate!.PriceRange!.MaximumPriceMinorUnits, Is.EqualTo(250));
            Assert.That(created.Blocks[1].GameName, Is.EqualTo("Alpha Game"));
        });
    }

    [Test]
    public async Task GetDefinitions_ReturnsNullForIdleQueueAndIdForActiveQueue()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Active state"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var activeDefinition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Active queue", ManualBlock(preset.Id, [1])),
            CancellationToken.None);
        var idleDefinition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Idle queue", ManualBlock(preset.Id, [1])),
            CancellationToken.None);

        var run = await service.StartRunAsync(activeDefinition.Id, TestDb.TestUserId, CancellationToken.None);
        var definitions = await service.GetDefinitionsAsync(TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(definitions.Single(x => x.Id == activeDefinition.Id).ActiveRunId, Is.EqualTo(run.Id));
            Assert.That(definitions.Single(x => x.Id == idleDefinition.Id).ActiveRunId, Is.Null);
        });
    }

    [Test]
    public async Task GlobalDefinition_IsReadOnlyToUsersAndCanBeClonedPersonally()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreateGlobalPresetAsync(
            TestDb.TestUserId,
            Preset("Global preset"),
            CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var global = await service.CreateGlobalDefinitionAsync(
            TestDb.TestUserId,
            Definition("Global queue", ManualBlock(preset.Id, [1])),
            CancellationToken.None);

        var visible = await service.GetDefinitionsAsync(TestDb.TestUserId, CancellationToken.None);
        var edit = await Assert.ThrowsAsync<AutomaticQueueRequestException>(() =>
            service.UpdateDefinitionAsync(
                global.Id,
                TestDb.TestUserId,
                Definition("Changed", ManualBlock(preset.Id, [1])),
                CancellationToken.None));
        var clone = await service.CloneDefinitionAsync(global.Id, TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(visible.Single(x => x.Id == global.Id).Scope, Is.EqualTo("global"));
            Assert.That(global.CanEdit, Is.False);
            Assert.That(global.CanClone, Is.True);
            Assert.That(edit!.StatusCode, Is.EqualTo(404));
            Assert.That(clone.Id, Is.Not.EqualTo(global.Id));
            Assert.That(clone.Scope, Is.EqualTo("personal"));
            Assert.That(clone.Blocks.Single().PresetId, Is.EqualTo(preset.Id));
        });
    }

    [Test]
    public async Task CreateDefinition_InvalidLaterBlockRejectsTheWholeDefinition()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Atomic"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var input = new AutomaticQueueWriteDto
        {
            Name = "Invalid chain",
            Blocks =
            [
                ManualBlock(preset.Id, [1]),
                new AutomaticQueueBlockWriteDto
                {
                    Key = Guid.NewGuid(),
                    Type = Wire.AutomaticQueueBlockTypeEnum.Delay,
                    DelaySeconds = 604801
                }
            ]
        };

        var exception = await Assert.ThrowsAsync<AutomaticQueueRequestException>(() =>
            service.CreateDefinitionAsync(TestDb.TestUserId, input, CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(exception!.StatusCode, Is.EqualTo(400));
            Assert.That(database.Context.AutomaticQueueDefinitions, Is.Empty);
            Assert.That(database.Context.AutomaticQueueBlocks, Is.Empty);
        });
    }

    [Test]
    public async Task CreateDefinition_RejectsASelectedProductOwnedByAnotherUser()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        database.Context.Products.Add(new Product
        {
            Id = 30,
            GameId = 1,
            Name = "Other owner's item",
            IsActive = true,
            UserId = "other-user"
        });
        database.Context.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = 30 });
        database.Context.SaveChanges();
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Ownership"), CancellationToken.None);
        var service = CreateService(database, manualChecks);

        var exception = await Assert.ThrowsAsync<AutomaticQueueRequestException>(() =>
            service.CreateDefinitionAsync(
                TestDb.TestUserId,
                Definition("Ownership", ManualBlock(preset.Id, [30])),
                CancellationToken.None));

        Assert.That(exception!.StatusCode, Is.EqualTo(400));
    }

    [Test]
    public async Task StartRun_FreezesSetupAndLocksDefinitionUntilRunCompletes()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Frozen"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var manualBlock = ManualBlock(preset.Id, null);
        manualBlock.BypassCache = true;
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Frozen queue", manualBlock),
            CancellationToken.None);

        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        var updatedPreset = Preset("Changed later");
        updatedPreset.ListingLimit = 99;
        await manualChecks.UpdatePresetAsync(preset.Id, updatedPreset, CancellationToken.None);
        var storedBlock = database.Context.AutomaticQueueRunBlocks.Single();
        var snapshot = JsonConvert.DeserializeObject<AutomaticQueueRunBlockSetupDto>(storedBlock.SetupJson)!;
        var secondStart = await Assert.ThrowsAsync<AutomaticQueueRequestException>(() =>
            service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None));
        var edit = await Assert.ThrowsAsync<AutomaticQueueRequestException>(() =>
            service.UpdateDefinitionAsync(definition.Id, TestDb.TestUserId, Definition("Edited", ManualBlock(preset.Id, null)), CancellationToken.None));

        Assert.Multiple(() =>
        {
            Assert.That(run.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Queued));
            Assert.That(snapshot.ManualCheckSetup!.PresetName, Is.EqualTo("Frozen"));
            Assert.That(snapshot.ManualCheckSetup.ListingLimit, Is.EqualTo(10));
            Assert.That(snapshot.ManualCheckSetup.BypassCache, Is.True);
            Assert.That(snapshot.Configuration.BypassCache, Is.True);
            Assert.That(snapshot.ManualCheckSetup.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 1 }));
            Assert.That(secondStart!.StatusCode, Is.EqualTo(409));
            Assert.That(edit!.StatusCode, Is.EqualTo(409));
        });
    }

    [Test]
    public async Task PresetCombination_RoundTripsAndResolvesLatestPresetsAtRunStart()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var first = await manualChecks.CreatePresetAsync(Preset("Paints"), CancellationToken.None);
        var second = await manualChecks.CreatePresetAsync(Preset("Effects"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var combinationBlock = new AutomaticQueueBlockWriteDto
        {
            Key = Guid.NewGuid(),
            Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
            GameUrlId = 1,
            TemplateMode = Wire.AutomaticQueueTemplateModeEnum.PresetCombination,
            PresetCombination = new ManualCheckPresetCombinationWriteDto
            {
                ListingLimit = 20,
                PriceRange = new ManualCheckPriceRangeDto
                {
                    Mode = Wire.ManualCheckPriceRangeModeEnum.Between,
                    MinimumPriceMinorUnits = 100,
                    MaximumPriceMinorUnits = 300
                },
                Terms =
                [
                    new ManualCheckPresetCombinationTermWriteDto { PresetId = first.Id },
                    new ManualCheckPresetCombinationTermWriteDto
                    {
                        PresetId = second.Id,
                        Operator = Wire.ManualCheckPresetCombinationOperatorEnum.And
                    }
                ]
            }
        };
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Combined", combinationBlock),
            CancellationToken.None);
        var updatedSecond = Preset("Effects");
        updatedSecond.Criteria[0].ValueContains = "Changed before start";
        await manualChecks.UpdatePresetAsync(second.Id, updatedSecond, CancellationToken.None);

        await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        var storedBlock = database.Context.AutomaticQueueRunBlocks.Single();
        var snapshot = JsonConvert.DeserializeObject<AutomaticQueueRunBlockSetupDto>(storedBlock.SetupJson)!;
        updatedSecond.Criteria[0].ValueContains = "Changed after start";
        await manualChecks.UpdatePresetAsync(second.Id, updatedSecond, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(definition.Blocks[0].TemplateMode, Is.EqualTo(Wire.AutomaticQueueTemplateModeEnum.PresetCombination));
            Assert.That(definition.Blocks[0].PresetCombination!.Terms.Select(x => x.PresetId), Is.EqualTo(new[] { first.Id, second.Id }));
            Assert.That(definition.Blocks[0].PresetCombination!.PriceRange!.MinimumPriceMinorUnits, Is.EqualTo(100));
            Assert.That(snapshot.ManualCheckSetup!.ListingLimit, Is.EqualTo(20));
            Assert.That(snapshot.ManualCheckSetup.PriceRange!.MaximumPriceMinorUnits, Is.EqualTo(300));
            Assert.That(snapshot.ManualCheckSetup.Criteria[^1].ValueContains, Is.EqualTo("Changed before start"));
            Assert.That(snapshot.ManualCheckSetup.PresetCombination!.Terms.Select(x => x.PresetName), Is.EqualTo(new[] { "Paints", "Effects" }));
        });
    }

    [Test]
    public async Task DeletePreset_PresetCombinationReference_RemovesDefinitionBlock()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var first = await manualChecks.CreatePresetAsync(Preset("First"), CancellationToken.None);
        var second = await manualChecks.CreatePresetAsync(Preset("Second"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var block = new AutomaticQueueBlockWriteDto
        {
            Key = Guid.NewGuid(),
            Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
            GameUrlId = 1,
            TemplateMode = Wire.AutomaticQueueTemplateModeEnum.PresetCombination,
            PresetCombination = new ManualCheckPresetCombinationWriteDto
            {
                ListingLimit = 10,
                Terms =
                [
                    new ManualCheckPresetCombinationTermWriteDto { PresetId = first.Id },
                    new ManualCheckPresetCombinationTermWriteDto
                    {
                        PresetId = second.Id,
                        Operator = Wire.ManualCheckPresetCombinationOperatorEnum.Or
                    }
                ]
            }
        };
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Stale combination", block),
            CancellationToken.None);
        await manualChecks.DeletePresetAsync(TestDb.TestUserId, second.Id, CancellationToken.None);
        var updated = await service.GetDefinitionAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(updated!.Blocks, Is.Empty);
            Assert.That(database.Context.AutomaticQueueRuns, Is.Empty);
            Assert.That(database.Context.AutomaticQueueRunBlocks, Is.Empty);
        });
    }

    [Test]
    public async Task PersonalOrder_ChangesPreparedBlocksWithoutReplayingClaimedProducts()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        foreach (var id in new long[] { 98, 99 })
        {
            database.Context.Products.Add(new Product { Id = id, GameId = 1, Name = $"Extra {id}", IsActive = true });
            database.Context.GameUrlsProducts.Add(new GameUrlProducts { ProductId = id, GameUrlId = 1 });
        }
        database.Context.SaveChanges();
        var token = CancellationToken.None;
        var user = TestDb.TestUserId;
        var checks = new ManualCheckDataService(database.Factory);
        var preset = await checks.CreatePresetAsync(Preset("Repeated order"), token);
        var service = CreateService(database, checks);
        var definition = await service.CreateDefinitionAsync(user, new AutomaticQueueWriteDto
        {
            Name = "Personal order",
            Blocks = [ManualBlock(preset.Id, [1, 98, 99]), ManualBlock(preset.Id, [1, 99])]
        }, token);
        var queue = await service.StartRunAsync(definition.Id, user, token);
        await service.ProcessActiveRunsAsync(token);
        var active = await service.GetRunAsync(queue.Id, user, token);
        var child = active!.Blocks[0].ManualCheckRunId!.Value;
        var first = (await checks.MarkRunningAndGetRunAsync(child, token))!.Setup;
        Assert.That(await checks.ClaimAndSkipAsync(child, 0, first, token), Is.False);
        database.Context.ProductListOrders.Add(new ProductListOrder
        {
            UserId = user,
            GameUrlId = 1,
            ProductIdsJson = "[99,98,1]",
            Revision = Guid.NewGuid()
        });
        database.Context.SaveChanges();
        Assert.That(await checks.ClaimAndSkipAsync(child, 1, first, token), Is.False);
        Assert.That(first.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 1, 99, 98 }));
        Assert.That(await checks.ClaimAndSkipAsync(child, 2, first, token), Is.False);
        await checks.CompleteAsync(child, ManualCheckRunStatusEnum.Succeeded, new(), token);
        await service.ProcessActiveRunsAsync(token);
        await service.ProcessActiveRunsAsync(token);
        var next = await service.GetRunAsync(queue.Id, user, token);
        var second = next!.Blocks[1].ManualCheckRunId!.Value;
        var repeated = (await checks.MarkRunningAndGetRunAsync(second, token))!.Setup;
        Assert.That(await checks.ClaimAndSkipAsync(second, 0, repeated, token), Is.False);
        Assert.That(repeated.Products.Select(x => x.ProductId), Is.EqualTo(new long[] { 99, 1 }));
    }

    [TestCase(false, false)]
    [TestCase(true, false)]
    [TestCase(true, true)]
    public async Task RequeueAsync_RepeatedBlocks_PreservesUpcomingSlotsAndRestoresNextBlock(bool alreadySkipped, bool lastClaimed)
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        database.Context.Products.Add(new Product { Id = 99, GameId = 1, Name = "Second", IsActive = true });
        database.Context.GameUrlsProducts.Add(new GameUrlProducts { ProductId = 99, GameUrlId = 1 });
        database.Context.SaveChanges();
        var token = CancellationToken.None;
        var user = TestDb.TestUserId;
        var time = new MutableTimeProvider(DateTimeOffset.UtcNow);
        var checks = new ManualCheckDataService(database.Factory, time);
        var preset = await checks.CreatePresetAsync(Preset("Repeated"), token);
        var service = CreateService(database, checks, time);
        var definition = await service.CreateDefinitionAsync(user, new AutomaticQueueWriteDto
        {
            Name = "Repeated",
            Blocks = [ManualBlock(preset.Id, [1, 99]), ManualBlock(preset.Id, [1, 99])]
        }, token);
        var queue = await service.StartRunAsync(definition.Id, user, token);
        await service.ProcessActiveRunsAsync(token);
        var active = await service.GetRunAsync(queue.Id, user, token);
        var child = active!.Blocks[0].ManualCheckRunId!.Value;
        var snapshot = (await checks.MarkRunningAndGetRunAsync(child, token))!.Setup;
        var skipped = snapshot.Products.First().ProductId;
        var other = snapshot.Products.Last().ProductId;
        Assert.That(other, Is.Not.EqualTo(skipped));
        Assert.That(await checks.SkipAsync(user, queue.Id, true, 1, skipped, false, token), Is.True);
        if (alreadySkipped)
        {
            Assert.That(await checks.ClaimAndSkipAsync(child, 0, snapshot, token), Is.True);
        }
        if (lastClaimed)
        {
            Assert.That(await checks.ClaimAndSkipAsync(child, 1, snapshot, token), Is.False);
        }
        Assert.That(await checks.RequeueAsync("other", queue.Id, true, 1, skipped, token), Is.False);
        Assert.That(await checks.RequeueAsync(user, queue.Id, true, 1, skipped, token), Is.True);
        Assert.That(await checks.RequeueAsync(user, queue.Id, true, 1, skipped, token), Is.False);
        if (!alreadySkipped)
        {
            Assert.That(await checks.ClaimAndSkipAsync(child, 0, snapshot, token), Is.False);
        }
        if (!lastClaimed)
        {
            Assert.That(await checks.ClaimAndSkipAsync(child, 1, snapshot, token), Is.False);
        }

        Assert.That(snapshot.Products.Select(x => x.ProductId), Is.EqualTo(new[] { skipped, other }));
        Assert.That(snapshot.SkippedIndexes?.Count ?? 0, Is.EqualTo(alreadySkipped ? 1 : 0));
        await checks.CompleteAsync(child, ManualCheckRunStatusEnum.Succeeded, new(), token);

        await service.ProcessActiveRunsAsync(token);
        await service.ProcessActiveRunsAsync(token);
        var next = await service.GetRunAsync(queue.Id, user, token);
        var second = next!.Blocks[1].ManualCheckRunId!.Value;
        var repeated = (await checks.MarkRunningAndGetRunAsync(second, token))!.Setup;
        Assert.That(repeated.Products.Count(x => x.ProductId == skipped), Is.EqualTo(1));
        var index = repeated.Products.FindIndex(x => x.ProductId == skipped);
        Assert.That(await checks.ClaimAndSkipAsync(second, index, repeated, token), Is.False);
    }

    [Test]
    public async Task ProcessActiveRuns_ManualDelayManual_UsesTimeProviderAndContinuesAfterFailure()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var time = new MutableTimeProvider(new DateTimeOffset(2026, 9, 27, 8, 0, 0, TimeSpan.Zero));
        var manualChecks = new ManualCheckDataService(database.Factory, time);
        var preset = await manualChecks.CreatePresetAsync(Preset("Sequence"), CancellationToken.None);
        var manualRun = await manualChecks.CreateRunAsync(TestDb.TestUserId, 1, preset.Id, null, false, [1], CancellationToken.None);
        await manualChecks.MarkRunningAndGetRunAsync(manualRun.Id, CancellationToken.None);
        time.Advance(TimeSpan.FromSeconds(15));
        await manualChecks.CompleteAsync(manualRun.Id, ManualCheckRunStatusEnum.Succeeded, new(), CancellationToken.None);
        var service = CreateService(database, manualChecks, time);
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            new AutomaticQueueWriteDto
            {
                Name = "Sequence",
                Blocks =
                [
                    ManualBlock(preset.Id, [1]),
                    new AutomaticQueueBlockWriteDto { Key = Guid.NewGuid(), Type = Wire.AutomaticQueueBlockTypeEnum.Delay, DelaySeconds = 30 },
                    ManualBlock(preset.Id, [1])
                ]
            },
            CancellationToken.None);
        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);

        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var first = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var firstChildRunId = first!.Blocks[0].ManualCheckRunId
            ?? throw new AssertionException("The first manual block did not create a child run.");
        await manualChecks.MarkRunningAndGetRunAsync(firstChildRunId, CancellationToken.None);
        time.Advance(TimeSpan.FromSeconds(25));
        await manualChecks.CompleteAsync(
            firstChildRunId,
            ManualCheckRunStatusEnum.CompletedWithErrors,
            new ManualCheckRunResultsDto
            {
                Errors = [new ManualCheckProductErrorDto { ProductId = 1, ProductName = "Rocket Launcher", Error = "Warning" }]
            },
            CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        time.Advance(TimeSpan.FromSeconds(30));
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var beforeFailure = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        await manualChecks.FailAsync(
            beforeFailure!.Blocks[2].ManualCheckRunId!.Value,
            "Expected test failure",
            null,
            CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var completed = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var access = new AutomationAccessService(database.Factory, time, NullLogger<AutomationAccessService>.Instance);
        var usage = await access.GetUsageAsync(TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(completed!.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.CompletedWithErrors));
            Assert.That(completed.Blocks.Select(x => x.Status), Is.EqualTo(new[]
            {
                Wire.AutomaticQueueBlockRunStatusEnum.CompletedWithWarnings,
                Wire.AutomaticQueueBlockRunStatusEnum.Succeeded,
                Wire.AutomaticQueueBlockRunStatusEnum.Failed
            }));
            Assert.That(completed.Blocks[0].WarningCount, Is.EqualTo(1));
            Assert.That(completed.CompletedBlocks, Is.EqualTo(3));
            Assert.That(usage.UsedSeconds, Is.EqualTo(40));
            Assert.That(usage.RemainingSeconds, Is.EqualTo(usage.LimitSeconds - 40));
        });
    }

    [Test]
    public async Task PauseResumeAndCancel_DelayPreservesRemainderAndSkipsFollowingBlocks()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Pause"), CancellationToken.None);
        var time = new MutableTimeProvider(new DateTimeOffset(2026, 9, 27, 9, 0, 0, TimeSpan.Zero));
        var service = CreateService(database, manualChecks, time);
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            new AutomaticQueueWriteDto
            {
                Name = "Pause and cancel",
                Blocks =
                [
                    new AutomaticQueueBlockWriteDto { Key = Guid.NewGuid(), Type = Wire.AutomaticQueueBlockTypeEnum.Delay, DelaySeconds = 60 },
                    ManualBlock(preset.Id, [1])
                ]
            },
            CancellationToken.None);
        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        time.Advance(TimeSpan.FromSeconds(20));

        var paused = await service.PauseRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var resumed = await service.ContinueRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var canceled = await service.CancelRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(paused.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Paused));
            Assert.That(paused.Blocks[0].RemainingDelaySeconds, Is.EqualTo(40));
            Assert.That(resumed.Blocks[0].WaitUntilUtc, Is.EqualTo(time.GetUtcNow().UtcDateTime.AddSeconds(40)));
            Assert.That(canceled.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Canceled));
            Assert.That(canceled.Blocks[0].Status, Is.EqualTo(Wire.AutomaticQueueBlockRunStatusEnum.Canceled));
            Assert.That(canceled.Blocks[1].Status, Is.EqualTo(Wire.AutomaticQueueBlockRunStatusEnum.Skipped));
        });
    }

    [Test]
    public async Task RecoverInterruptedRuns_PausesQueueAndChildAtTheCurrentBlock()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var time = new MutableTimeProvider(new DateTimeOffset(2026, 9, 27, 8, 0, 0, TimeSpan.Zero));
        var manualChecks = new ManualCheckDataService(database.Factory, time);
        var preset = await manualChecks.CreatePresetAsync(Preset("Recovery"), CancellationToken.None);
        var service = CreateService(database, manualChecks, time);
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Recovery", ManualBlock(preset.Id, [1])),
            CancellationToken.None);
        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var running = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var childId = running!.Blocks[0].ManualCheckRunId!.Value;
        await manualChecks.MarkRunningAndGetRunAsync(childId, CancellationToken.None);
        time.Advance(TimeSpan.FromSeconds(12));

        await service.RecoverInterruptedRunsAsync(CancellationToken.None);
        var recovered = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var child = await manualChecks.GetRunAsync(childId, CancellationToken.None);
        time.Advance(TimeSpan.FromMinutes(5));
        var access = new AutomationAccessService(database.Factory, time, NullLogger<AutomationAccessService>.Instance);
        var usage = await access.GetUsageAsync(TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(recovered!.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Paused));
            Assert.That(recovered.Blocks[0].Status, Is.EqualTo(Wire.AutomaticQueueBlockRunStatusEnum.Paused));
            Assert.That(child!.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Paused));
            Assert.That(usage.UsedSeconds, Is.EqualTo(12));
        });
    }

    [Test]
    public async Task PauseAndResume_ManualBlockContinuesTheSameChildRun()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Manual pause"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Manual pause", ManualBlock(preset.Id, [1])),
            CancellationToken.None);
        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var running = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var childRunId = running!.Blocks[0].ManualCheckRunId!.Value;
        await manualChecks.MarkRunningAndGetRunAsync(childRunId, CancellationToken.None);

        var pauseRequested = await service.PauseRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        await manualChecks.MarkPausedAsync(childRunId, CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var paused = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var resumed = await service.ContinueRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(pauseRequested.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.PauseRequested));
            Assert.That(paused!.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Paused));
            Assert.That(resumed.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Running));
            Assert.That(resumed.Blocks[0].ManualCheckRunId, Is.EqualTo(childRunId));
        });
    }

    [Test]
    public async Task RoleLoss_QueuedRunIsCanceledBeforeChildCreation()
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Queued"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Queued", ManualBlock(preset.Id, [1])),
            CancellationToken.None);
        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        database.Context.UserRoles.Remove(database.Context.UserRoles.Single());
        await database.Context.SaveChangesAsync();

        await service.ProcessActiveRunsAsync(CancellationToken.None);

        var canceled = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        Assert.That(canceled!.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Canceled));
        Assert.That(database.Context.ManualCheckRuns, Is.Empty);
    }

    [TestCase(false, false)]
    [TestCase(false, true)]
    [TestCase(true, false)]
    [TestCase(true, true)]
    public async Task RoleLoss_ProcessingOrRecoveryCancelsQueueAndChild(bool paused, bool recover)
    {
        using var database = TestDb.CreateSeededDatabase();
        PrepareManualSource(database);
        var manualChecks = new ManualCheckDataService(database.Factory);
        var preset = await manualChecks.CreatePresetAsync(Preset("Role loss"), CancellationToken.None);
        var service = CreateService(database, manualChecks);
        var definition = await service.CreateDefinitionAsync(
            TestDb.TestUserId,
            Definition("Role loss", ManualBlock(preset.Id, [1])),
            CancellationToken.None);
        var run = await service.StartRunAsync(definition.Id, TestDb.TestUserId, CancellationToken.None);
        await service.ProcessActiveRunsAsync(CancellationToken.None);
        var running = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var childId = running!.Blocks[0].ManualCheckRunId!.Value;
        await manualChecks.MarkRunningAndGetRunAsync(childId, CancellationToken.None);
        if (paused)
        {
            await service.RecoverInterruptedRunsAsync(CancellationToken.None);
        }

        database.Context.UserRoles.Remove(database.Context.UserRoles.Single());
        await database.Context.SaveChangesAsync();
        if (recover)
        {
            await service.RecoverInterruptedRunsAsync(CancellationToken.None);
        }
        else
        {
            await service.ProcessActiveRunsAsync(CancellationToken.None);
        }

        var canceled = await service.GetRunAsync(run.Id, TestDb.TestUserId, CancellationToken.None);
        var child = await manualChecks.GetRunAsync(childId, CancellationToken.None);
        Assert.That(canceled!.Status, Is.EqualTo(Wire.AutomaticQueueRunStatusEnum.Canceled));
        Assert.That(child!.Status, Is.EqualTo(Wire.ManualCheckRunStatusEnum.Canceled));
        Assert.That(await service.GetDefinitionAsync(definition.Id, TestDb.TestUserId, CancellationToken.None), Is.Not.Null);
    }

    private static AutomaticQueueDataService CreateService(
        TestDatabase database,
        ManualCheckDataService manualChecks,
        TimeProvider? timeProvider = null)
    {
        database.Context.Roles.Add(new IdentityRole { Id = "admin", Name = SecurityPolicies.AdminRole });
        database.Context.UserRoles.Add(new IdentityUserRole<string> { UserId = TestDb.TestUserId, RoleId = "admin" });
        database.Context.SaveChanges();
        return new AutomaticQueueDataService(
            database.Factory,
            manualChecks,
            new ManualCheckQueue(),
            timeProvider ?? new MutableTimeProvider(DateTimeOffset.UtcNow),
            NullLogger<AutomaticQueueDataService>.Instance);
    }

    private static void PrepareManualSource(TestDatabase database)
    {
        var source = database.Context.GameUrls.Single(x => x.Id == 1);
        source.ScrapingModeId = (long)ScrapingModeEnum.ManualBatch;
        source.PartialUrl = "https://steamcommunity.com/market/listings/440/";
        database.Context.SaveChanges();
    }

    private static AutomaticQueueWriteDto Definition(string name, AutomaticQueueBlockWriteDto block)
    {
        return new AutomaticQueueWriteDto { Name = name, Blocks = [block] };
    }

    private static AutomaticQueueBlockWriteDto ManualBlock(long presetId, List<long>? productIds)
    {
        return new AutomaticQueueBlockWriteDto
        {
            Key = Guid.NewGuid(),
            Type = Wire.AutomaticQueueBlockTypeEnum.ManualCheck,
            GameUrlId = 1,
            TemplateMode = Wire.AutomaticQueueTemplateModeEnum.SavedPreset,
            PresetId = presetId,
            ProductIds = productIds
        };
    }

    private static ManualCheckPresetWriteDto Preset(string name)
    {
        return new ManualCheckPresetWriteDto
        {
            GameId = 1,
            GameUrlIds = [1],
            Name = name,
            ListingLimit = 10,
            Criteria = [new ManualCheckCriterionDto { ValueContains = "Unusual" }]
        };
    }

    private sealed class MutableTimeProvider(DateTimeOffset utcNow) : TimeProvider
    {
        private DateTimeOffset _current = utcNow;

        public override DateTimeOffset GetUtcNow() => _current;

        public void Advance(TimeSpan duration) => _current = _current.Add(duration);
    }
}
