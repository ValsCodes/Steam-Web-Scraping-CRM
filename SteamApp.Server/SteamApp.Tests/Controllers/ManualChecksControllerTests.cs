using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SteamApp.Application.Abstractions.Persistence;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Application.Common.Exceptions;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Contracts.Pagination;
using SteamApp.WebAPI.Endpoints.Controllers;
using SteamApp.WebAPI.Security;
using Wire = SteamApp.Contracts.Enums;

namespace SteamApp.Tests.Controllers;

[TestFixture]
public sealed class ManualChecksControllerTests
{
    [Test]
    public async Task GetRunHistory_UsesAuthenticatedUserAndReturnsRequestedPage()
    {
        var data = new Mock<IManualCheckDataService>();
        var request = new ManualCheckHistoryPageQuery { GameId = 440, PageNumber = 2 };
        var page = new PagedResponse<ManualCheckRunSummaryDto>
        {
            Items = [Summary(55)],
            PageNumber = 2,
            PageSize = 20,
            TotalCount = 21,
            TotalPages = 2
        };
        data.Setup(x => x.GetRunHistoryAsync("test-user", request, It.IsAny<CancellationToken>()))
            .ReturnsAsync(page);
        var controller = Controller(data, new Mock<IManualCheckQueue>());

        var result = await controller.GetRunHistory(request);

        Assert.That((result as OkObjectResult)?.Value, Is.SameAs(page));
        data.Verify(x => x.GetRunHistoryAsync("test-user", request, It.IsAny<CancellationToken>()), Times.Once);
    }

    [TestCase(false)]
    [TestCase(true)]
    public async Task ContinueRun_StoredSettings_UsesCurrentRoleBeforeEnqueuing(bool admin)
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var controller = Controller(data, queue);
        if (admin)
        {
            ((ClaimsIdentity)controller.User.Identity!).AddClaim(new Claim(ClaimTypes.Role, SecurityPolicies.AdminRole));
        }
        data.Setup(x => x.ContinueAsync(12, false, It.IsAny<CancellationToken>()))
            .ThrowsAsync(new ManualCheckRequestException(StatusCodes.Status403Forbidden, "Restricted settings."));
        data.Setup(x => x.ContinueAsync(12, true, It.IsAny<CancellationToken>())).ReturnsAsync(Summary(12));
        queue.Setup(x => x.EnqueueAsync(12, It.IsAny<CancellationToken>())).Returns(ValueTask.CompletedTask);

        var result = await controller.ContinueRun(12);
        Assert.That((result as ObjectResult)?.StatusCode, Is.EqualTo(admin ? 202 : 403));
        queue.Verify(x => x.EnqueueAsync(12, It.IsAny<CancellationToken>()), admin ? Times.Once() : Times.Never());
    }

    [Test]
    public async Task GetRunHistory_InvalidRangeOrMissingUser_DoesNotQueryHistory()
    {
        var data = new Mock<IManualCheckDataService>();
        var controller = Controller(data, new Mock<IManualCheckQueue>());
        var date = new DateTimeOffset(2026, 8, 15, 0, 0, 0, TimeSpan.Zero);

        var invalid = await controller.GetRunHistory(new ManualCheckHistoryPageQuery { FromUtc = date, ToUtcExclusive = date });
        controller.HttpContext.User = new ClaimsPrincipal();
        var unauthorized = await controller.GetRunHistory(new ManualCheckHistoryPageQuery());

        Assert.Multiple(() =>
        {
            Assert.That((invalid as ObjectResult)?.StatusCode, Is.EqualTo(400));
            Assert.That(unauthorized, Is.TypeOf<UnauthorizedResult>());
        });
        data.Verify(x => x.GetRunHistoryAsync(It.IsAny<string>(), It.IsAny<ManualCheckHistoryPageQuery>(), It.IsAny<CancellationToken>()), Times.Never);
    }

    [Test]
    public async Task GetConditionOperators_ReturnsSeededLookupValues()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.GetConditionOperatorsAsync(It.IsAny<CancellationToken>()))
            .ReturnsAsync([new ManualCheckConditionOperatorDto { Id = 1, Name = "AND" }]);
        var controller = Controller(data, queue);

        var result = await controller.GetConditionOperators();

        var values = (result as OkObjectResult)?.Value as IReadOnlyList<ManualCheckConditionOperatorDto>;
        Assert.That(values?.Single().Name, Is.EqualTo("AND"));
    }

    [Test]
    public async Task CreateRunReturnsAcceptedAndEnqueuesTheNewSharedRun()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.CreateRunAsync(
                "test-user",
                8,
                4,
                null,
                true,
                It.Is<IReadOnlyList<long>?>(ids => ids != null && ids.SequenceEqual(new long[] { 2, 3 })),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(Summary(55));
        queue.Setup(x => x.EnqueueAsync(55, It.IsAny<CancellationToken>()))
            .Returns(ValueTask.CompletedTask);
        var controller = Controller(data, queue);
        ((ClaimsIdentity)controller.User.Identity!).AddClaim(new Claim(ClaimTypes.Role, SecurityPolicies.AdminRole));

        var result = await controller.CreateRun(
            new ManualCheckRunRequestDto
            {
                GameUrlId = 8,
                PresetId = 4,
                BypassCache = true,
                ProductIds = [2, 3]
            });

        var accepted = result as AcceptedAtActionResult;
        Assert.Multiple(() =>
        {
            Assert.That(accepted, Is.Not.Null);
            Assert.That((accepted!.Value as ManualCheckRunAcceptedDto)?.RunId, Is.EqualTo(55));
        });
        queue.Verify(x => x.EnqueueAsync(55, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task CreateRun_MemberWithAssignedGlobalPreset_EnqueuesSelectedProducts()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var controller = Controller(data, queue);
        var assigned = new ManualCheckPresetDto
        {
            Id = 8,
            Scope = "global",
            GameUrlIds = [10],
            CanRun = true
        };
        data.Setup(x => x.GetPresetsAsync("test-user", 1, 10, It.IsAny<CancellationToken>()))
            .ReturnsAsync([assigned]);
        data.Setup(x => x.GetPresetsAsync("test-user", null, 10, It.IsAny<CancellationToken>()))
            .ReturnsAsync([assigned]);
        data.Setup(x => x.CreateRunAsync(
                "test-user", 10, 8, null, false,
                It.Is<IReadOnlyList<long>?>(ids => ids != null && ids.SequenceEqual(new long[] { 1, 2, 3 })),
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(Summary(77));
        queue.Setup(x => x.EnqueueAsync(77, It.IsAny<CancellationToken>())).Returns(ValueTask.CompletedTask);

        var response = (OkObjectResult)await controller.GetPresets(1, 10);
        var preset = ((IReadOnlyList<ManualCheckPresetDto>)response.Value!).Single();
        var result = await controller.CreateRun(new ManualCheckRunRequestDto
        {
            GameUrlId = 10,
            PresetId = preset.Id,
            ProductIds = [1, 2, 3]
        });

        Assert.That(result, Is.TypeOf<AcceptedAtActionResult>());
        queue.Verify(x => x.EnqueueAsync(77, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task Member_CannotUsePersonalUnassignedOrWrongListPresets()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var controller = Controller(data, queue);
        data.Setup(x => x.GetPresetsAsync("test-user", 440, 8, It.IsAny<CancellationToken>()))
            .ReturnsAsync([
                new ManualCheckPresetDto { Id = 1, Scope = "personal", GameUrlIds = [8] },
                new ManualCheckPresetDto { Id = 2, Scope = "global", GameUrlIds = [] },
                new ManualCheckPresetDto { Id = 3, Scope = "global", GameUrlIds = [9] }
            ]);
        var response = (OkObjectResult)await controller.GetPresets(440, 8);
        Assert.That((IReadOnlyList<ManualCheckPresetDto>)response.Value!, Is.Empty);

        data.Setup(x => x.GetPresetsAsync("test-user", null, 8, It.IsAny<CancellationToken>()))
            .ReturnsAsync([new ManualCheckPresetDto { Id = 1, Scope = "personal", GameUrlIds = [8] }]);
        var single = await controller.CreateRun(new ManualCheckRunRequestDto { GameUrlId = 8, PresetId = 1 });
        var combined = await controller.CreateRun(new ManualCheckRunRequestDto
        {
            GameUrlId = 8,
            PresetCombination = new ManualCheckPresetCombinationWriteDto
            {
                ListingLimit = 10,
                Terms = [new ManualCheckPresetCombinationTermWriteDto { PresetId = 3 }]
            }
        });
        Assert.That((single as ObjectResult)?.StatusCode, Is.EqualTo(409));
        Assert.That((combined as ObjectResult)?.StatusCode, Is.EqualTo(409));
        queue.VerifyNoOtherCalls();
    }

    [Test]
    public async Task CreateRun_UserOverrides_RejectsBeforeCreatingOrEnqueuing()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var controller = Controller(data, queue);
        ManualCheckRunRequestDto[] forbidden =
        [
            new() { GameUrlId = 8, PresetId = 4, BypassCache = true },
            new() { GameUrlId = 8, PrivateTemplate = new() },
            new() { GameUrlId = 8, PresetCombination = new() { ListingLimit = 30 } },
            new() { GameUrlId = 8, PresetCombination = new() { PriceRange = new() } },
            new() { GameUrlId = 8, PresetCombination = new() { CooldownMinutes = 2 } }
        ];
        foreach (var request in forbidden)
        {
            var result = await controller.CreateRun(request);
            Assert.That((result as ObjectResult)?.StatusCode, Is.EqualTo(403));
        }
        data.VerifyNoOtherCalls();
        queue.VerifyNoOtherCalls();
    }

    [Test]
    public async Task CreateRun_PresetCombination_PassesAuthenticatedUserAndRecipeToTheService()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.UserOwnsGameUrlAsync("test-user", 8, It.IsAny<CancellationToken>())).ReturnsAsync(true);
        data.Setup(x => x.GetPresetsAsync("test-user", null, 8, It.IsAny<CancellationToken>()))
            .ReturnsAsync([
                new ManualCheckPresetDto { Id = 4, Scope = "global", GameUrlIds = [8] },
                new ManualCheckPresetDto { Id = 5, Scope = "global", GameUrlIds = [8] }
            ]);
        var combination = new ManualCheckPresetCombinationWriteDto
        {
            ListingLimit = 10,
            Terms =
            [
                new ManualCheckPresetCombinationTermWriteDto { PresetId = 4 },
                new ManualCheckPresetCombinationTermWriteDto
                {
                    PresetId = 5,
                    Operator = Wire.ManualCheckPresetCombinationOperatorEnum.And
                }
            ]
        };
        data.Setup(x => x.CreateRunAsync(
                "test-user",
                8,
                null,
                combination,
                false,
                null,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(Summary(56));
        queue.Setup(x => x.EnqueueAsync(56, It.IsAny<CancellationToken>()))
            .Returns(ValueTask.CompletedTask);
        var controller = Controller(data, queue);

        var result = await controller.CreateRun(new ManualCheckRunRequestDto
        {
            GameUrlId = 8,
            PresetCombination = combination
        });

        Assert.That(result, Is.TypeOf<AcceptedAtActionResult>());
        data.Verify(x => x.CreateRunAsync(
            "test-user",
            8,
            null,
            combination,
            false,
            null,
            It.IsAny<CancellationToken>()), Times.Once);
        queue.Verify(x => x.EnqueueAsync(56, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task PresetCrudScopesOwnershipThroughTheAuthenticatedGame()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var input = new ManualCheckPresetWriteDto
        {
            GameId = 440,
            Name = "Shared",
            Criteria =
            [
                new ManualCheckCriterionDto
                {
                    ConditionOperatorId = null,
                    ValueContains = "Sheen"
                }
            ]
        };
        data.Setup(x => x.CreatePresetAsync("test-user", input, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckPresetDto { Id = 9, GameId = 440, Name = "Shared" });
        data.Setup(x => x.GetPresetsAsync("test-user", 440, null, It.IsAny<CancellationToken>()))
            .ReturnsAsync([new ManualCheckPresetDto { Id = 9, GameId = 440, Name = "Shared" }]);
        var controller = Controller(data, queue);

        var create = await controller.CreatePreset(input);
        var list = await controller.GetPresets(440);

        Assert.Multiple(() =>
        {
            Assert.That(create, Is.TypeOf<CreatedAtActionResult>());
            Assert.That((list as OkObjectResult)?.Value, Is.AssignableTo<IReadOnlyList<ManualCheckPresetDto>>());
            Assert.That(typeof(ManualCheckPresetWriteDto).GetProperty("UserId"), Is.Null);
        });
        data.Verify(x => x.GetPresetsAsync("test-user", 440, null, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task DeletePreset_AuthenticatedOwner_PassesUserScopeToCascade()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.UserOwnsPresetAsync("test-user", 9, It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        var controller = Controller(data, queue);

        var result = await controller.DeletePreset(9);

        Assert.That(result, Is.TypeOf<NoContentResult>());
        data.Verify(x => x.DeletePresetAsync("test-user", 9, It.IsAny<CancellationToken>()), Times.Once);
    }

    [TestCase(true)]
    [TestCase(false)]
    public async Task GetRun_OnlyAdminsReceiveListingDiagnostics(bool admin)
    {
        var data = new Mock<IManualCheckDataService>();
        var controller = Controller(data, new Mock<IManualCheckQueue>());
        if (admin)
        {
            ((ClaimsIdentity)controller.User.Identity!).AddClaim(new Claim(ClaimTypes.Role, SecurityPolicies.AdminRole));
        }
        var attributes = new List<ManualCheckDescriptionMatchDto>
        {
            new() { Name = "Wear", Value = "New", MatchedCriterionIndexes = [2] }
        };
        var detail = new ManualCheckRunDetailDto
        {
            CorrelationId = "internal",
            Setup = new ManualCheckSetupDto
            {
                Criteria = [new ManualCheckCriterionDto { ValueContains = "Restricted" }],
                BypassCache = true
            },
            Results = new ManualCheckRunResultsDto
            {
                Errors = [new ManualCheckProductErrorDto { Error = "sensitive", ErrorType = "InvalidOperationException", HttpStatusCode = 502 }],
                ProductTraces = [new ManualCheckProductTraceDto
                {
                    SteamApiResultJson = "{}",
                    MatchEvaluated = true,
                    DurationMilliseconds = 21,
                    CheckedAssets = [new ManualCheckAssetCheckDto
                    {
                        AssetId = "asset", AppId = "app", ContextId = "context", ClassId = "class",
                        InstanceId = "instance", IconUrl = "icon", MarketName = "Hat", Matched = true,
                        PriceMinorUnits = 95, Descriptions = attributes
                    }]
                }],
                Matches = [new ManualCheckProductResultDto
                {
                    MatchedAssets = [new ManualCheckAssetMatchDto
                    {
                        AssetId = "asset", AppId = "app", ContextId = "context", ClassId = "class",
                        InstanceId = "instance", IconUrl = "icon", MarketName = "Hat",
                        PriceMinorUnits = 95, Descriptions = attributes
                    }]
                }]
            }
        };
        data.Setup(x => x.GetRunAsync(12, It.IsAny<CancellationToken>())).ReturnsAsync(detail);

        var result = (OkObjectResult)await controller.GetRun(12);
        var trace = ((ManualCheckRunDetailDto)result.Value!).Results.ProductTraces.Single();
        Assert.That(trace.SteamApiResultJson, Is.EqualTo(admin ? "{}" : null));
        Assert.That(detail.CorrelationId, Is.EqualTo(admin ? "internal" : string.Empty));
        Assert.That(trace.DurationMilliseconds, Is.EqualTo(admin ? 21 : (long?)null));
        var listing = trace.CheckedAssets.Single();
        var match = detail.Results.Matches.Single().MatchedAssets.Single();
        Assert.That(listing.Matched, Is.True);
        Assert.That(listing.MarketName, Is.EqualTo("Hat"));
        Assert.That(match.PriceMinorUnits, Is.EqualTo(95));
        string[] identifiers = admin ? ["app", "context", "asset", "class", "instance", "icon"] : ["", "", "", "", "", ""];
        Assert.That(new[] { listing.AppId, listing.ContextId, listing.AssetId, listing.ClassId, listing.InstanceId, listing.IconUrl }, Is.EqualTo(identifiers));
        Assert.That(new[] { match.AppId, match.ContextId, match.AssetId, match.ClassId, match.InstanceId, match.IconUrl }, Is.EqualTo(identifiers));
        foreach (var attribute in new[] { listing.Descriptions.Single(), match.Descriptions.Single() })
        {
            Assert.That(attribute.Value, Is.EqualTo("New"));
            Assert.That(attribute.MatchedCriterionIndexes.Count, Is.EqualTo(admin ? 1 : 0));
            Assert.That(attribute.MatchesRule || attribute.MatchedCriterionIndexes.Count > 0, Is.True);
        }
        Assert.That(trace.MatchEvaluated, Is.True);
        Assert.That(detail.Setup.Criteria.Count, Is.EqualTo(admin ? 1 : 0));
        Assert.That(detail.Setup.BypassCache, Is.EqualTo(admin));
        var error = detail.Results.Errors.Single();
        Assert.That(error.Error, Is.EqualTo(admin ? "sensitive" : "The product could not be checked."));
        Assert.That(error.HttpStatusCode, Is.EqualTo(admin ? 502 : (int?)null));
    }

    [TestCase(nameof(ManualChecksController.GetConditionOperators))]
    [TestCase(nameof(ManualChecksController.CreatePreset))]
    [TestCase(nameof(ManualChecksController.UpdatePreset))]
    [TestCase(nameof(ManualChecksController.DeletePreset))]
    [TestCase(nameof(ManualChecksController.ClonePreset))]
    [TestCase(nameof(ManualChecksController.UpdateListingLimit))]
    public void ManualCheckConfiguration_RequiresAdminPolicy(string action)
    {
        var policies = typeof(ManualChecksController).GetMethod(action)!
            .GetCustomAttributes(typeof(AuthorizeAttribute), true)
            .Cast<AuthorizeAttribute>().Select(x => x.Policy);

        Assert.That(policies, Does.Contain(SecurityPolicies.AdminOnly));
    }

    [TestCase(false)]
    [TestCase(true)]
    public async Task GetPresets_RegularAccount_OnlyReceivesRunnableReferences(bool admin)
    {
        var data = new Mock<IManualCheckDataService>();
        var controller = Controller(data, new Mock<IManualCheckQueue>());
        if (admin)
        {
            ((ClaimsIdentity)controller.User.Identity!).AddClaim(new Claim(ClaimTypes.Role, SecurityPolicies.AdminRole));
        }
        data.Setup(x => x.GetPresetsAsync("test-user", 440, null, It.IsAny<CancellationToken>()))
            .ReturnsAsync([new ManualCheckPresetDto
            {
                Id = 9,
                GameId = 440,
                Scope = "global",
                GameUrlIds = [8],
                CanEdit = true,
                CanClone = true,
                Criteria = [new ManualCheckCriterionDto { ValueContains = "Restricted" }]
            }]);

        var result = (OkObjectResult)await controller.GetPresets(440);
        var preset = ((IReadOnlyList<ManualCheckPresetDto>)result.Value!).Single();
        Assert.That(preset.Criteria.Count, Is.EqualTo(admin ? 1 : 0));
        Assert.That(preset.CanEdit, Is.EqualTo(admin));
        Assert.That(preset.CanClone, Is.EqualTo(admin));
    }

    [Test]
    public void AutomaticQueues_RequireAdminPolicy()
    {
        var policies = typeof(AutomaticCheckQueuesController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), true)
            .Cast<AuthorizeAttribute>().Select(x => x.Policy);

        Assert.That(policies, Does.Contain(SecurityPolicies.AdminOnly));
    }

    [Test]
    public async Task DetailAndRerunUseTheHistoryRunId()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.GetRunAsync(12, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckRunDetailDto { Id = 12, PresetName = "Historical" });
        data.Setup(x => x.RerunAsync(12, false, It.IsAny<CancellationToken>()))
            .ReturnsAsync(Summary(13));
        queue.Setup(x => x.EnqueueAsync(13, It.IsAny<CancellationToken>()))
            .Returns(ValueTask.CompletedTask);
        var controller = Controller(data, queue);

        var detail = await controller.GetRun(12);
        var rerun = await controller.Rerun(12);

        Assert.Multiple(() =>
        {
            Assert.That(detail, Is.TypeOf<OkObjectResult>());
            Assert.That(rerun, Is.TypeOf<AcceptedAtActionResult>());
        });
        queue.Verify(x => x.EnqueueAsync(13, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task CancelMarksTheRunCanceledAndSignalsItsQueueToken()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.CancelAsync(12, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckRunDetailDto
            {
                Id = 12,
                PresetName = "Historical",
                Status = Wire.ManualCheckRunStatusEnum.Canceled,
                CheckedProducts = 2,
                TotalProducts = 5
            });
        queue.Setup(x => x.TryCancel(12)).Returns(true);
        var controller = Controller(data, queue);

        var result = await controller.CancelRun(12);

        Assert.That((result as OkObjectResult)?.Value, Is.TypeOf<ManualCheckRunDetailDto>());
        queue.Verify(x => x.TryCancel(12), Times.Once);
    }

    [Test]
    public async Task PauseAndContinue_UseTheSameRunAndSignalTheQueue()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.PauseAsync(12, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckRunDetailDto
            {
                Id = 12,
                PresetName = "Historical",
                Status = Wire.ManualCheckRunStatusEnum.PauseRequested,
                CheckedProducts = 2,
                TotalProducts = 5
            });
        data.Setup(x => x.ContinueAsync(12, false, It.IsAny<CancellationToken>()))
            .ReturnsAsync(Summary(12));
        queue.Setup(x => x.TryPause(12)).Returns(true);
        queue.Setup(x => x.EnqueueAsync(12, It.IsAny<CancellationToken>()))
            .Returns(ValueTask.CompletedTask);
        var controller = Controller(data, queue);

        var pauseResult = await controller.PauseRun(12);
        var continueResult = await controller.ContinueRun(12);

        Assert.Multiple(() =>
        {
            Assert.That(pauseResult, Is.TypeOf<OkObjectResult>());
            Assert.That(continueResult, Is.TypeOf<AcceptedAtActionResult>());
            Assert.That(
                ((continueResult as AcceptedAtActionResult)!.Value as ManualCheckRunAcceptedDto)!.RunId,
                Is.EqualTo(12));
        });
        queue.Verify(x => x.TryPause(12), Times.Once);
        queue.Verify(x => x.EnqueueAsync(12, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task UpdateListingLimit_UpdatesOnlyAnOwnedStandaloneRun()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        data.Setup(x => x.UpdateListingLimitAsync(12, 25, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckRunDetailDto
            {
                Id = 12,
                PresetName = "Historical",
                Status = Wire.ManualCheckRunStatusEnum.Paused,
                Setup = new ManualCheckSetupDto { ListingLimit = 25 }
            });
        var controller = Controller(data, queue);

        var result = await controller.UpdateListingLimit(
            12,
            new ManualCheckListingLimitUpdateDto { ListingLimit = 25 });

        Assert.That((result as OkObjectResult)?.Value, Is.TypeOf<ManualCheckRunDetailDto>());
        data.Verify(x => x.UserOwnsRunAsync("test-user", 12, It.IsAny<CancellationToken>()), Times.Once);
        data.Verify(x => x.UpdateListingLimitAsync(12, 25, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task UpdateListingLimit_RejectsAQueueOwnedRun()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var controller = Controller(data, queue);
        data.Setup(x => x.IsQueueOwnedRunAsync(12, It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);

        var result = await controller.UpdateListingLimit(
            12,
            new ManualCheckListingLimitUpdateDto { ListingLimit = 25 });

        Assert.Multiple(() =>
        {
            Assert.That(result, Is.TypeOf<ObjectResult>());
            Assert.That((result as ObjectResult)?.StatusCode, Is.EqualTo(409));
        });
        data.Verify(
            x => x.UpdateListingLimitAsync(It.IsAny<long>(), It.IsAny<int>(), It.IsAny<CancellationToken>()),
            Times.Never);
    }

    [Test]
    public async Task QueueOwnedRunRejectsDirectControlOperations()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var controller = Controller(data, queue);
        data.Setup(x => x.IsQueueOwnedRunAsync(12, It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);

        var result = await controller.CancelRun(12);

        Assert.Multiple(() =>
        {
            Assert.That(result, Is.TypeOf<ObjectResult>());
            Assert.That((result as ObjectResult)?.StatusCode, Is.EqualTo(409));
        });
        data.Verify(x => x.CancelAsync(It.IsAny<long>(), It.IsAny<CancellationToken>()), Times.Never);
        queue.Verify(x => x.TryCancel(It.IsAny<long>()), Times.Never);
    }

    [Test]
    public void ContinueRun_KeepsTheExpensiveApiRateLimit()
    {
        var rateLimit = typeof(ManualChecksController)
            .GetMethod(nameof(ManualChecksController.ContinueRun))!
            .GetCustomAttributes(typeof(EnableRateLimitingAttribute), inherit: true)
            .Cast<EnableRateLimitingAttribute>()
            .Single();

        Assert.That(rateLimit.PolicyName, Is.EqualTo(SecurityPolicies.ExpensiveApiRateLimit));
    }

    [Test]
    public void ControllerKeepsSharedEndpointsBehindTheAuthenticatedApiPolicy()
    {
        var authorize = typeof(ManualChecksController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), inherit: true)
            .Cast<AuthorizeAttribute>()
            .Single();

        Assert.That(authorize.Policy, Is.EqualTo(SecurityPolicies.ApiUser));
    }

    [Test]
    public async Task EndpointHandlesRequestErrorInlineWithoutHandleAsyncWrapper()
    {
        var data = new Mock<IManualCheckDataService>();
        var queue = new Mock<IManualCheckQueue>();
        var input = new ManualCheckPresetWriteDto { GameId = 440, Name = "Duplicate" };
        data.Setup(x => x.CreatePresetAsync("test-user", input, It.IsAny<CancellationToken>()))
            .ThrowsAsync(new ManualCheckRequestException(409, "Preset already exists."));
        var controller = Controller(data, queue);

        var result = await controller.CreatePreset(input);

        Assert.Multiple(() =>
        {
            Assert.That(result, Is.TypeOf<ObjectResult>());
            Assert.That((result as ObjectResult)?.StatusCode, Is.EqualTo(409));
            Assert.That(
                typeof(ManualChecksController).GetMethod(
                    "HandleAsync",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic),
                Is.Null);
        });
    }

    private static ManualChecksController Controller(
        Mock<IManualCheckDataService> data,
        Mock<IManualCheckQueue> queue)
    {
        data.Setup(x => x.UserOwnsGameAsync("test-user", It.IsAny<long>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        data.Setup(x => x.UserOwnsGameUrlAsync("test-user", It.IsAny<long>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        data.Setup(x => x.UserOwnsPresetAsync("test-user", It.IsAny<long>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        data.Setup(x => x.UserOwnsRunAsync("test-user", It.IsAny<long>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        data.Setup(x => x.IsQueueOwnedRunAsync(It.IsAny<long>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        var controller = new ManualChecksController(
            data.Object,
            queue.Object,
            NullLogger<ManualChecksController>.Instance);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [new Claim(ClaimTypes.NameIdentifier, "test-user")],
                    "Test"))
            }
        };
        return controller;
    }

    private static ManualCheckRunSummaryDto Summary(long id)
    {
        return new ManualCheckRunSummaryDto
        {
            Id = id,
            PresetName = "Shared",
            GameId = 440,
            GameUrlId = 8,
            Status = Wire.ManualCheckRunStatusEnum.Queued,
            CorrelationId = "test"
        };
    }
}
