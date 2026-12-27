using SteamApp.Application.Abstractions.Persistence;
using Wire = SteamApp.Contracts.Enums;
using SteamApp.Application.Features.ManualChecks;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Microsoft.Extensions.Caching.Distributed;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Microsoft.AspNetCore.WebUtilities;
using Newtonsoft.Json.Linq;
using Moq;
using Newtonsoft.Json;
using SteamApp.Application.Caching;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Application.JsonObjects;
using SteamApp.Domain.Enums;
using SteamApp.Application.Abstractions.Services;
using SteamApp.Tests.TestSupport;
using SteamApp.Infrastructure.ExternalServices.ManualChecks;

namespace SteamApp.Tests.Services;

[TestFixture]
public sealed class ManualCheckExecutionServiceTests
{
    [Test]
    public async Task ResolveListingUrlAsync_ExistingAlias_UsesOnlyTheSteamDescription()
    {
        const string prefix = "https://steamcommunity.com/market/listings/440/";
        var requests = 0;
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            requests++;
            var uri = request.RequestUri!;
            var query = QueryHelpers.ParseQuery(uri.Query);
            Assert.Multiple(() =>
            {
                Assert.That(uri.Host, Is.EqualTo("steamcommunity.com"));
                Assert.That(uri.AbsolutePath, Is.EqualTo("/market/actions"));
                Assert.That(query["q"].ToString(), Is.EqualTo("QueryDescription"));
                Assert.That(JArray.Parse(query["qp"].ToString()).Values<string>(), Is.EqualTo(new[] { "440", "L'Etranger" }));
            });
            return MarketResponse("""{"data":{"appid":440,"market_hash_name":"L'Étranger"}}""", "application/json");
        });
        var source = CreateListingSource(handler, Options.Create(new ManualCheckOptions { MaxAttempts = 1 }));

        var result = await source.ResolveListingUrlAsync(prefix + "L%27Etranger?filter=1#item", CancellationToken.None);

        Assert.That(result.Value, Is.EqualTo(prefix + "L%27%C3%89tranger?filter=1#item"));
        Assert.That(requests, Is.EqualTo(1));
    }

    [TestCase("https://steamcommunity.com.example/market/listings/440/item")]
    [TestCase("https://steamcommunity.com/market/listings/440/item/render")]
    public async Task ResolveListingUrlAsync_InvalidDestination_DoesNotContactSteam(string url)
    {
        var handler = new HttpMessageHandlerStub((_, _) => throw new AssertionException("Unexpected HTTP request."));
        var source = CreateListingSource(handler, Options.Create(new ManualCheckOptions()));

        var result = await source.ResolveListingUrlAsync(url, CancellationToken.None);

        Assert.That(result.Error?.Type, Is.EqualTo(SteamApp.Application.Common.Results.ErrorType.Validation));
    }

    [Test]
    public async Task ExecuteAsync_RetriesThreeTransientFailuresThenSucceeds()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            if (attempts < 4)
            {
                var transient = new HttpResponseMessage(HttpStatusCode.ServiceUnavailable);
                transient.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromMilliseconds(1));
                return transient;
            }
            return JsonResponse(new Listing { Success = true });
        });
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 4);

        await service.ExecuteAsync(10, CancellationToken.None, CancellationToken.None);

        Assert.That(attempts, Is.EqualTo(4));
        data.Verify(x => x.CompleteAsync(
            10,
            ManualCheckRunStatusEnum.Succeeded,
            It.Is<ManualCheckRunResultsDto>(r =>
                r.Errors.Count == 0 &&
                r.ProductTraces.Count == 1 &&
                r.ProductTraces[0].ProductId == 1 &&
                r.ProductTraces[0].MatchEvaluated &&
                !r.ProductTraces[0].Matched &&
                r.ProductTraces[0].DurationMilliseconds.HasValue &&
                r.ProductTraces[0].SteamApiResultJson!.Contains("\"success\":true")),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_RequeueDuringFinalClaim_ProcessesAppendedItemOnce()
    {
        var token = CancellationToken.None;
        var setup = Setup(Product(1, "First"), Product(2, "Second"));
        var data = DataServiceMock(setup);
        var handler = new HttpMessageHandlerStub((_, _) =>
            JsonResponse(new Listing { Success = true, TotalCount = 0 }));
        var worker = CreateService(handler, data.Object, maxAttempts: 1);
        data.Setup(x => x.ClaimAndSkipAsync(16, 0, setup, token))
            .Callback(() => setup.SkippedIndexes = [0])
            .ReturnsAsync(true);
        var tail = Setup(Product(1, "First"), Product(2, "Second"), Product(1, "First"));
        data.Setup(x => x.GetRunAsync(16, token)).ReturnsAsync(new ManualCheckRunDetailDto { Setup = tail });

        await worker.ExecuteAsync(16, token, CancellationToken.None);

        data.Verify(x => x.ClaimAndSkipAsync(16, 2, setup, token), Times.Once);
        data.Verify(x => x.UpdateProgressAsync(16, 3, It.IsAny<int>(), It.IsAny<int>(),
            It.Is<ManualCheckRunResultsDto>(r => r.ProductTraces.Count == 2 &&
                r.ProductTraces[0].ProductId == 2 && r.ProductTraces[1].ProductId == 1), token), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_NoListings_DoesNotRecordZeroAsAPriceRangeMatch()
    {
        var handler = new HttpMessageHandlerStub((_, _) =>
            JsonResponse(new Listing { Success = true, TotalCount = 0 }));
        var setup = Setup(Product(1, "First"));
        setup.PriceRange = new ManualCheckPriceRangeDto
        {
            Mode = Wire.ManualCheckPriceRangeModeEnum.Between,
            MinimumPriceMinorUnits = 0,
            MaximumPriceMinorUnits = 100
        };
        var data = DataServiceMock(setup);
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(16, CancellationToken.None, CancellationToken.None);

        data.Verify(x => x.CompleteAsync(
            16,
            ManualCheckRunStatusEnum.Succeeded,
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 0 &&
                results.ProductTraces.Count == 1 &&
                results.ProductTraces[0].MatchEvaluated &&
                results.ProductTraces[0].LowestCheckedPriceMinorUnits == null &&
                results.ProductTraces[0].PriceCurrencyCode == null &&
                results.ProductTraces[0].PriceRangeMatched == null),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_ContinuesAfterProductFailureAndCompletesWithPartialResults()
    {
        var matchingListing = new Listing { Success = true };
        matchingListing.Assets["440"] = new Dictionary<string, Dictionary<string, AssetDetail>>
        {
            ["2"] = new()
            {
                ["asset"] = new AssetDetail
                {
                    Descriptions = [new Description { Name = "attribute", Value = "Sheen: Mean Green" }]
                }
            }
        };
        matchingListing.TotalCount = 1;
        matchingListing.ListingInfo = new Dictionary<string, ListingInfo>
        {
            ["listing"] = new ListingInfo
            {
                ListingId = "listing",
                Price = 100,
                Fee = 15,
                Asset = new Asset { AppId = 440, ContextId = "2", Id = "asset" }
            }
        };
        var handler = new HttpMessageHandlerStub((request, _) =>
            request.RequestUri!.AbsoluteUri.Contains("First", StringComparison.Ordinal)
                ? JsonResponse(matchingListing)
                : new HttpResponseMessage(HttpStatusCode.BadRequest));
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(11, CancellationToken.None, CancellationToken.None);

        data.Verify(x => x.UpdateProgressAsync(
            11,
            2,
            1,
            1,
            It.Is<ManualCheckRunResultsDto>(results => results.Matches.Count == 1 && results.Errors.Count == 1),
            It.IsAny<CancellationToken>()), Times.Once);
        data.Verify(x => x.CompleteAsync(
            11,
            ManualCheckRunStatusEnum.CompletedWithErrors,
            It.Is<ManualCheckRunResultsDto>(r =>
                r.Matches.Count == 1 &&
                r.Errors.Count == 1 &&
                r.ProductTraces.Count == 2 &&
                r.ProductTraces.All(trace => trace.DurationMilliseconds.HasValue)),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_FailsRunWhenNoProductsCanBeChecked()
    {
        var handler = new HttpMessageHandlerStub((_, _) =>
            new HttpResponseMessage(HttpStatusCode.BadRequest));
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(12, CancellationToken.None, CancellationToken.None);

        data.Verify(x => x.FailAsync(
            12,
            It.Is<string>(message =>
                message.Contains("All 2 product checks failed.") &&
                message.Contains("HTTP 400")),
            It.Is<ManualCheckRunResultsDto>(r =>
                r.Errors.Count == 2 &&
                r.ProductTraces.Count == 2 &&
                r.ProductTraces.All(trace =>
                    trace.DurationMilliseconds.HasValue &&
                    trace.SteamApiResultJson == null) &&
                r.Errors.All(error =>
                    error.HttpStatusCode == 400 &&
                    error.ErrorType == nameof(HttpRequestException) &&
                    error.OccurredAtUtc.HasValue)),
            It.IsAny<CancellationToken>()), Times.Once);
        data.Verify(x => x.CompleteAsync(
            It.IsAny<long>(),
            It.IsAny<ManualCheckRunStatusEnum>(),
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Never);
    }

    [Test]
    public async Task ExecuteAsync_RecordsReadableTraceWhenSteamReturnsHtmlInsteadOfJson()
    {
        var handler = new HttpMessageHandlerStub((_, _) =>
            new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    "<!DOCTYPE html><html><body>Steam Market</body></html>",
                    Encoding.UTF8,
                    "text/html")
            });
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(13, CancellationToken.None, CancellationToken.None);

        data.Verify(x => x.FailAsync(
            13,
            It.Is<string>(message =>
                message.Contains("embedded listing data could not be read") &&
                !message.Contains("Unexpected character")),
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 1 &&
                results.Errors[0].HttpStatusCode == 200 &&
                results.Errors[0].ErrorType == nameof(HttpRequestException)),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_HtmlRateLimitPage_StopsRunAndStoresFullRetryAfter()
    {
        var attempts = 0;
        DistributedCacheEntryOptions? cacheOptions = null;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            var response = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    "<!DOCTYPE html><html><body>You've made too many requests recently. Please wait and try your request again later.</body></html>",
                    Encoding.UTF8,
                    "text/html")
            };
            response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromMinutes(5));
            return response;
        });
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var cache = StatefulCache(options => cacheOptions = options);
        var service = CreateService(handler, data.Object, maxAttempts: 4, cache.Object);

        await service.ExecuteAsync(26, CancellationToken.None, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(attempts, Is.EqualTo(1));
            Assert.That(cacheOptions?.AbsoluteExpirationRelativeToNow, Is.EqualTo(TimeSpan.FromMinutes(5)));
        });
        data.Verify(x => x.FailAsync(
            26,
            It.Is<string>(message =>
                message.Contains("rate-limited the automated market request") &&
                message.Contains("separate Steam session")),
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 1 &&
                results.Errors[0].HttpStatusCode == 429 &&
                results.Errors[0].ErrorType == nameof(HttpRequestException)),
            It.IsAny<CancellationToken>()), Times.Once);
        data.Verify(x => x.UpdateProgressAsync(
            It.IsAny<long>(),
            It.IsAny<int>(),
            It.IsAny<int>(),
            It.IsAny<int>(),
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Never);
    }

    [Test]
    public async Task ExecuteAsync_SharedRateLimitCooldown_PreventsOutboundRequest()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return JsonResponse(new Listing { Success = true });
        });
        var cache = EmptyCache();
        cache.Setup(x => x.GetAsync(
                CacheKeys.ManualCheckSteamRateLimit,
                It.IsAny<CancellationToken>()))
            .ReturnsAsync(Encoding.UTF8.GetBytes(
                DateTimeOffset.UtcNow.AddMinutes(5).ToString("O")));
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 4, cache.Object);

        await service.ExecuteAsync(27, CancellationToken.None, CancellationToken.None);

        Assert.That(attempts, Is.Zero);
        data.Verify(x => x.FailAsync(
            27,
            It.Is<string>(message => message.Contains("previous rate-limit response")),
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 1 &&
                results.Errors[0].HttpStatusCode == 429),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_Http429_StopsWithoutTransientRetry()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return new HttpResponseMessage(HttpStatusCode.TooManyRequests);
        });
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var service = CreateService(handler, data.Object, maxAttempts: 4);

        await service.ExecuteAsync(28, CancellationToken.None, CancellationToken.None);

        Assert.That(attempts, Is.EqualTo(1));
        data.Verify(x => x.FailAsync(
            28,
            It.Is<string>(message => message.Contains("HTTP 429")),
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 1 &&
                results.Errors[0].HttpStatusCode == 429),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_MultipleProducts_UsesOneConfiguredUserAgentForTheRun()
    {
        var userAgents = new List<string>();
        var acceptHeaders = new List<string>();
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            userAgents.Add(request.Headers.UserAgent.ToString());
            acceptHeaders.Add(string.Join(",", request.Headers.Accept.Select(x => x.ToString())));
            return JsonResponse(new Listing { Success = true });
        });
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var service = CreateService(
            handler,
            data.Object,
            maxAttempts: 1,
            userAgents: ["TestAgent-A/1.0", "TestAgent-B/1.0"]);

        await service.ExecuteAsync(29, CancellationToken.None, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(userAgents, Is.EqualTo(new[] { "TestAgent-B/1.0", "TestAgent-B/1.0" }));
            Assert.That(acceptHeaders, Has.All.Contains("text/html"));
        });
    }

    [TestCase(false)]
    [TestCase(true)]
    public async Task ExecuteAsync_ServerRenderedMarketPage_ParsesLegacyAndCurrentPayloads(bool currentFormat)
    {
        const string itemName = "Strange Specialized Killstreak Scattergun";
        var requests = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            requests++;
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    SteamMarketPage("Sheen: Mean Green", currentFormat: currentFormat, itemName: itemName),
                    Encoding.UTF8,
                    "text/html")
            };
        });
        var setup = Setup(Product(1, itemName));
        setup.PriceRange = new ManualCheckPriceRangeDto
        {
            Mode = Wire.ManualCheckPriceRangeModeEnum.Above,
            MinimumPriceMinorUnits = 200
        };
        var data = DataServiceMock(setup);
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(14, CancellationToken.None, CancellationToken.None);

        Assert.That(requests, Is.EqualTo(1));
        data.Verify(x => x.CompleteAsync(
            14,
            ManualCheckRunStatusEnum.Succeeded,
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 0 &&
                results.Matches.Count == 1 &&
                results.ProductTraces.Count == 1 &&
                results.ProductTraces[0].MatchEvaluated &&
                results.ProductTraces[0].Matched &&
                results.ProductTraces[0].MatchedAssetCount == 1 &&
                results.ProductTraces[0].LowestCheckedPriceMinorUnits == 115 &&
                results.ProductTraces[0].PriceCurrencyCode == "EUR" &&
                results.ProductTraces[0].PriceRangeMatched == false &&
                results.Matches[0].MatchedAssets.Count == 1 &&
                results.Matches[0].MatchedAssets[0].PriceMinorUnits == 115 &&
                results.Matches[0].MatchedAssets[0].PriceCurrencyCode == "EUR" &&
                results.Matches[0].MatchedAssets[0].PriceRangeMatched == false &&
                results.Matches[0].MatchedAssets[0].Descriptions[0].Value == "Sheen: Mean Green"),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [TestCase("Force-A-Nature", "Force-a-Nature", "Force-a-Nature")]
    [TestCase("L'Etranger", "L'Étranger", "L%27%C3%89tranger")]
    public async Task ExecuteAsync_AliasHasEmptyEmbeddedListings_QueriesAndLinksCanonicalMarketName(
        string aliasItem,
        string canonicalItem,
        string encodedItem)
    {
        const string itemPrefix = "Strange Specialized Killstreak ";
        var alias = itemPrefix + aliasItem;
        var canonical = itemPrefix + canonicalItem;
        var canonicalUrl = "https://steamcommunity.com/market/listings/440/Strange%20Specialized%20Killstreak%20" + encodedItem;
        var requests = new List<string>();
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            var query = QueryHelpers.ParseQuery(request.RequestUri!.Query);
            if (request.RequestUri.AbsolutePath != "/market/actions")
            {
                requests.Add("page");
                return MarketResponse(MarketPageWithQueries(
                    new
                    {
                        queryKey = new object[] { "market", "description", 440, alias },
                        state = new { data = new { appid = 440, market_hash_name = canonical } }
                    },
                    new
                    {
                        queryKey = new object[] { "market_item_search", new { appid = 440, strItemName = alias } },
                        state = new { data = new { pages = new[] { new { eResult = 1, start = 0, total_count = 0, listings = Array.Empty<object>() } } } }
                    }), "text/html");
            }

            requests.Add(query["q"].ToString());
            Assert.Multiple(() =>
            {
                Assert.That(JArray.Parse(query["qp"].ToString())[0]!.Value<string>("strItemName"), Is.EqualTo(canonical));
                Assert.That(query["currency"].ToString(), Is.EqualTo("3"));
                Assert.That(request.Headers.GetValues("x-valve-request-type"), Is.EqualTo(new[] { "queryAction" }));
            });
            return MarketResponse(MarketListingActionResponse);
        });
        var data = DataServiceMock(Setup(Product(1, alias)));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(34, CancellationToken.None, CancellationToken.None);

        Assert.That(requests, Is.EqualTo(new[] { "page", "QueryListingsForItem" }));
        data.Verify(x => x.CompleteAsync(34, ManualCheckRunStatusEnum.Succeeded,
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 0 &&
                results.Matches.Count == 1 &&
                results.Matches[0].FullUrl == canonicalUrl &&
                results.ProductTraces[0].FullUrl == canonicalUrl &&
                results.ProductTraces[0].LowestCheckedPriceMinorUnits == 115),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_MarketShellAndBusyResponse_RetriesListingAction()
    {
        const string name = "Strange Specialized Killstreak Black Box";
        var requests = new List<string>();
        var listingAttempts = 0;
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            if (request.RequestUri!.AbsolutePath != "/market/actions")
            {
                requests.Add("page");
                return MarketResponse(MarketPageWithQueries(), "text/html");
            }

            var query = QueryHelpers.ParseQuery(request.RequestUri.Query);
            var action = query["q"].ToString();
            requests.Add(action);
            if (action == "QueryDescription")
            {
                Assert.That(JArray.Parse(query["qp"].ToString()).Values<string>(), Is.EqualTo(new[] { "440", name }));
                return MarketResponse(JsonConvert.SerializeObject(new { data = new { appid = 440, market_hash_name = name } }));
            }

            return MarketResponse(++listingAttempts == 1 ? """{"data":{"eResult":10}}""" : MarketListingActionResponse);
        });
        var data = DataServiceMock(Setup(Product(1, name)));
        var service = CreateService(handler, data.Object, maxAttempts: 2);

        await service.ExecuteAsync(35, CancellationToken.None, CancellationToken.None);

        Assert.That(requests, Is.EqualTo(new[] { "page", "QueryDescription", "QueryListingsForItem", "QueryListingsForItem" }));
        data.Verify(x => x.CompleteAsync(35, ManualCheckRunStatusEnum.Succeeded,
            It.Is<ManualCheckRunResultsDto>(results => results.Errors.Count == 0 && results.Matches.Count == 1),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_CanonicalListingActionConfirmsZeroListings_CompletesWithoutMatches()
    {
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            if (request.RequestUri!.AbsolutePath != "/market/actions")
            {
                return MarketResponse(MarketPageWithQueries(new
                {
                    queryKey = new object[] { "market", "description", 440, "First" },
                    state = new { data = new { appid = 440, market_hash_name = "First" } }
                }), "text/html");
            }

            return MarketResponse("""{"data":{"eResult":1,"start":0,"total_count":0,"listings":[]}}""");
        });
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(36, CancellationToken.None, CancellationToken.None);

        data.Verify(x => x.CompleteAsync(36, ManualCheckRunStatusEnum.Succeeded,
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 0 && results.Matches.Count == 0 && results.ProductTraces[0].MatchEvaluated),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_ListingActionRateLimit_StopsFurtherRequestsAndStoresCooldown()
    {
        var requests = 0;
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            requests++;
            if (request.RequestUri!.AbsolutePath != "/market/actions")
            {
                return MarketResponse(MarketPageWithQueries(new
                {
                    queryKey = new object[] { "market", "description", 440, "First" },
                    state = new { data = new { appid = 440, market_hash_name = "First" } }
                }), "text/html");
            }

            var response = MarketResponse("""{"data":{"eResult":84}}""");
            response.Headers.RetryAfter = new RetryConditionHeaderValue(TimeSpan.FromMinutes(6));
            return response;
        });
        DistributedCacheEntryOptions? cooldown = null;
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var cache = StatefulCache(options => cooldown = options);
        var service = CreateService(handler, data.Object, maxAttempts: 3, cache.Object);

        await service.ExecuteAsync(37, CancellationToken.None, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(requests, Is.EqualTo(2));
            Assert.That(cooldown?.AbsoluteExpirationRelativeToNow, Is.EqualTo(TimeSpan.FromMinutes(6)));
        });
        data.Verify(x => x.FailAsync(37, It.IsAny<string>(),
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 1 && results.Errors[0].HttpStatusCode == 429),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_RecordsActionableErrorWhenListingsHaveNoUsablePrice()
    {
        var handler = new HttpMessageHandlerStub((_, _) =>
            new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    SteamMarketPage("Sheen: Mean Green", price: 0, fee: 0),
                    Encoding.UTF8,
                    "text/html")
            });
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(15, CancellationToken.None, CancellationToken.None);

        data.Verify(x => x.CompleteAsync(
            15,
            ManualCheckRunStatusEnum.CompletedWithErrors,
            It.Is<ManualCheckRunResultsDto>(results =>
                results.Errors.Count == 1 &&
                results.ProductTraces.Count == 1 &&
                !results.ProductTraces[0].MatchEvaluated &&
                !results.ProductTraces[0].Matched &&
                results.Errors[0].ErrorType == nameof(InvalidOperationException) &&
                results.Errors[0].Error.Contains("usable price and asset information")),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_SuccessfulResponseIsCachedForTwentyMinutes()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return JsonResponse(new Listing { Success = true });
        });
        DistributedCacheEntryOptions? cacheOptions = null;
        var cache = StatefulCache(options => cacheOptions = options);
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 1, cache.Object);

        await service.ExecuteAsync(16, CancellationToken.None, CancellationToken.None);
        await service.ExecuteAsync(17, CancellationToken.None, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(attempts, Is.EqualTo(1));
            Assert.That(cacheOptions?.AbsoluteExpirationRelativeToNow, Is.EqualTo(TimeSpan.FromMinutes(20)));
        });
    }

    [Test]
    public async Task ExecuteAsync_BypassCacheFetchesAndReplacesSteamResponse()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return JsonResponse(new Listing { Success = true });
        });
        var cache = StatefulCache();
        var cachedRun = CreateService(
            handler,
            DataServiceMock(Setup(Product(1, "First"))).Object,
            maxAttempts: 1,
            cache.Object);
        var refreshRun = CreateService(
            handler,
            DataServiceMock(Setup(true, Product(1, "First"))).Object,
            maxAttempts: 1,
            cache.Object);

        await cachedRun.ExecuteAsync(18, CancellationToken.None, CancellationToken.None);
        await refreshRun.ExecuteAsync(19, CancellationToken.None, CancellationToken.None);

        Assert.That(attempts, Is.EqualTo(2));
        cache.Verify(x => x.SetAsync(
            It.IsAny<string>(),
            It.IsAny<byte[]>(),
            It.IsAny<DistributedCacheEntryOptions>(),
            It.IsAny<CancellationToken>()), Times.Exactly(2));
    }

    [Test]
    public async Task ExecuteAsync_CacheReadFailureFallsBackToSteam()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return JsonResponse(new Listing { Success = true });
        });
        var cache = new Mock<IDistributedCache>();
        cache.Setup(x => x.GetAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new InvalidOperationException("Cache unavailable"));
        cache.Setup(x => x.SetAsync(
                It.IsAny<string>(),
                It.IsAny<byte[]>(),
                It.IsAny<DistributedCacheEntryOptions>(),
                It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        var data = DataServiceMock(Setup(Product(1, "First")));
        var service = CreateService(handler, data.Object, maxAttempts: 1, cache.Object);

        await service.ExecuteAsync(20, CancellationToken.None, CancellationToken.None);

        Assert.That(attempts, Is.EqualTo(1));
        data.Verify(x => x.CompleteAsync(
            20,
            ManualCheckRunStatusEnum.Succeeded,
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_CustomCooldown_AppliesOnceBetweenTwoChecks()
    {
        var handler = new HttpMessageHandlerStub((_, _) => JsonResponse(new Listing { Success = true }));
        var setup = Setup(Product(1, "First"), Product(2, "Second"));
        setup.CooldownMinutes = 1;
        setup.CooldownSeconds = 9;
        var data = DataServiceMock(setup);
        var delay = new Mock<IManualCheckDelay>();
        delay.Setup(x => x.DelayAsync(It.IsAny<TimeSpan>(), It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        var service = CreateService(handler, data.Object, maxAttempts: 1, delay: delay.Object);

        await service.ExecuteAsync(21, CancellationToken.None, CancellationToken.None);

        delay.Verify(x => x.DelayAsync(TimeSpan.FromSeconds(69), It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_NullCooldown_UsesConfiguredDefault()
    {
        var handler = new HttpMessageHandlerStub((_, _) => JsonResponse(new Listing { Success = true }));
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var delay = new Mock<IManualCheckDelay>();
        delay.Setup(x => x.DelayAsync(It.IsAny<TimeSpan>(), It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        var service = CreateService(
            handler,
            data.Object,
            maxAttempts: 1,
            delay: delay.Object,
            defaultDelay: TimeSpan.FromSeconds(3));

        await service.ExecuteAsync(22, CancellationToken.None, CancellationToken.None);

        delay.Verify(x => x.DelayAsync(TimeSpan.FromSeconds(3), It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_PauseDuringProduct_CancelsAndMarksPausedWithoutProgress()
    {
        var attempts = 0;
        using var pause = new CancellationTokenSource();
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            pause.Cancel();
            return JsonResponse(new Listing { Success = true });
        });
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(23, CancellationToken.None, pause.Token);

        Assert.That(attempts, Is.EqualTo(1));
        data.Verify(x => x.MarkPausedAsync(23, It.IsAny<CancellationToken>()), Times.Once);
        data.Verify(x => x.UpdateProgressAsync(
            It.IsAny<long>(),
            It.IsAny<int>(),
            It.IsAny<int>(),
            It.IsAny<int>(),
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Never);
        data.Verify(x => x.CompleteAsync(
            It.IsAny<long>(),
            It.IsAny<ManualCheckRunStatusEnum>(),
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Never);
    }

    [Test]
    public async Task ExecuteAsync_PauseDuringCooldown_ReleasesBeforeTheNextProduct()
    {
        var attempts = 0;
        using var pause = new CancellationTokenSource();
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return JsonResponse(new Listing { Success = true });
        });
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        var delay = new Mock<IManualCheckDelay>();
        delay.Setup(x => x.DelayAsync(It.IsAny<TimeSpan>(), It.IsAny<CancellationToken>()))
            .Returns((TimeSpan _, CancellationToken token) =>
            {
                pause.Cancel();
                return Task.FromCanceled(token);
            });
        var service = CreateService(handler, data.Object, maxAttempts: 1, delay: delay.Object);

        await service.ExecuteAsync(24, CancellationToken.None, pause.Token);

        Assert.That(attempts, Is.EqualTo(1));
        data.Verify(x => x.MarkPausedAsync(24, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_ContinuedRun_ResumesAtTheFirstUncheckedProduct()
    {
        var requestedProducts = new List<string>();
        var handler = new HttpMessageHandlerStub((request, _) =>
        {
            requestedProducts.Add(request.RequestUri!.AbsoluteUri);
            return JsonResponse(new Listing { Success = true });
        });
        var setup = Setup(Product(1, "First"), Product(2, "Second"));
        var data = new Mock<IManualCheckDataService>();
        data.Setup(x => x.MarkRunningAndGetRunAsync(25, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckRunDetailDto
            {
                Id = 25,
                Status = Wire.ManualCheckRunStatusEnum.Running,
                CheckedProducts = 1,
                Setup = setup,
                Results = new ManualCheckRunResultsDto
                {
                    ProductTraces =
                    [
                        new ManualCheckProductTraceDto
                        {
                            ProductId = 1,
                            ProductName = "First",
                            MatchEvaluated = true
                        }
                    ]
                }
            });
        var service = CreateService(handler, data.Object, maxAttempts: 1);

        await service.ExecuteAsync(25, CancellationToken.None, CancellationToken.None);

        Assert.Multiple(() =>
        {
            Assert.That(requestedProducts, Has.Count.EqualTo(1));
            Assert.That(requestedProducts[0], Does.Contain("Second"));
        });
        data.Verify(x => x.UpdateProgressAsync(
            25,
            2,
            0,
            0,
            It.Is<ManualCheckRunResultsDto>(results => results.ProductTraces.Count == 2),
            It.IsAny<CancellationToken>()), Times.Once);
    }

    [Test]
    public async Task ExecuteAsync_CancellationDuringCooldown_StopsBeforeNextProduct()
    {
        var attempts = 0;
        var handler = new HttpMessageHandlerStub((_, _) =>
        {
            attempts++;
            return JsonResponse(new Listing { Success = true });
        });
        var data = DataServiceMock(Setup(Product(1, "First"), Product(2, "Second")));
        using var cancellation = new CancellationTokenSource();
        var delay = new Mock<IManualCheckDelay>();
        delay.Setup(x => x.DelayAsync(It.IsAny<TimeSpan>(), It.IsAny<CancellationToken>()))
            .Returns((TimeSpan _, CancellationToken token) =>
            {
                cancellation.Cancel();
                return Task.FromCanceled(token);
            });
        var service = CreateService(handler, data.Object, maxAttempts: 1, delay: delay.Object);

        await Assert.CatchAsync<OperationCanceledException>(async () =>
            await service.ExecuteAsync(23, cancellation.Token, CancellationToken.None));

        Assert.That(attempts, Is.EqualTo(1));
        data.Verify(x => x.CompleteAsync(
            It.IsAny<long>(),
            It.IsAny<ManualCheckRunStatusEnum>(),
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Never);
        data.Verify(x => x.FailAsync(
            It.IsAny<long>(),
            It.IsAny<string>(),
            It.IsAny<ManualCheckRunResultsDto>(),
            It.IsAny<CancellationToken>()), Times.Never);
    }

    private static ManualCheckExecutionService CreateService(
        HttpMessageHandler handler,
        IManualCheckDataService dataService,
        int maxAttempts,
        IDistributedCache? cache = null,
        IManualCheckDelay? delay = null,
        TimeSpan? defaultDelay = null,
        IReadOnlyList<string>? userAgents = null)
    {
        var options = Options.Create(new ManualCheckOptions
        {
            DelayBetweenRequests = defaultDelay ?? TimeSpan.Zero,
            RetryBaseDelay = TimeSpan.FromMilliseconds(1),
            RequestTimeout = TimeSpan.FromSeconds(2),
            RateLimitCooldown = TimeSpan.FromMinutes(15),
            RateLimitJitter = TimeSpan.Zero,
            MaxAttempts = maxAttempts,
            UserAgents = userAgents?.ToList() ?? ["TestAgent/1.0"]
        });
        var listingSource = CreateListingSource(handler, options, cache);
        return new ManualCheckExecutionService(
            listingSource,
            dataService,
            delay ?? new ImmediateManualCheckDelay(),
            NullLogger<ManualCheckExecutionService>.Instance);
    }

    private static SteamManualCheckListingSource CreateListingSource(
        HttpMessageHandler handler,
        IOptions<ManualCheckOptions> options,
        IDistributedCache? cache = null)
    {
        var client = new HttpClient(handler);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(x => x.CreateClient(ManualCheckOptions.HttpClientName)).Returns(client);
        return new SteamManualCheckListingSource(
            factory.Object,
            options,
            cache ?? EmptyCache().Object,
            NullLogger<SteamManualCheckListingSource>.Instance);
    }

    private static Mock<IManualCheckDataService> DataServiceMock(ManualCheckSetupDto setup)
    {
        var data = new Mock<IManualCheckDataService>();
        data.Setup(x => x.MarkRunningAndGetRunAsync(
                It.IsAny<long>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ManualCheckRunDetailDto
            {
                Status = Wire.ManualCheckRunStatusEnum.Running,
                Setup = setup,
                Results = new ManualCheckRunResultsDto()
            });
        return data;
    }

    private static ManualCheckSetupDto Setup(params ManualCheckProductInputDto[] products)
    {
        return Setup(false, products);
    }

    private static ManualCheckSetupDto Setup(
        bool bypassCache,
        params ManualCheckProductInputDto[] products)
    {
        return new ManualCheckSetupDto
        {
            ListingLimit = 10,
            BypassCache = bypassCache,
            Criteria =
            [
                new ManualCheckCriterionDto
                {
                    ConditionOperatorId = null,
                    ValueContains = "Mean Green"
                }
            ],
            Products = products.ToList()
        };
    }

    private static Mock<IDistributedCache> EmptyCache()
    {
        var cache = new Mock<IDistributedCache>();
        cache.Setup(x => x.GetAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((byte[]?)null);
        cache.Setup(x => x.SetAsync(
                It.IsAny<string>(),
                It.IsAny<byte[]>(),
                It.IsAny<DistributedCacheEntryOptions>(),
                It.IsAny<CancellationToken>()))
            .Returns(Task.CompletedTask);
        return cache;
    }

    private static Mock<IDistributedCache> StatefulCache(
        Action<DistributedCacheEntryOptions>? onSet = null)
    {
        byte[]? value = null;
        var cache = new Mock<IDistributedCache>();
        cache.Setup(x => x.GetAsync(It.IsAny<string>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(() => value);
        cache.Setup(x => x.SetAsync(
                It.IsAny<string>(),
                It.IsAny<byte[]>(),
                It.IsAny<DistributedCacheEntryOptions>(),
                It.IsAny<CancellationToken>()))
            .Callback((string _, byte[] bytes, DistributedCacheEntryOptions options, CancellationToken _) =>
            {
                value = bytes;
                onSet?.Invoke(options);
            })
            .Returns(Task.CompletedTask);
        return cache;
    }

    private static ManualCheckProductInputDto Product(long id, string name)
    {
        return new ManualCheckProductInputDto
        {
            ProductId = id,
            ProductName = name,
            GameUrlId = 1,
            GameUrlName = "Market",
            FullUrl = $"https://steamcommunity.com/market/listings/440/{name}"
        };
    }

    private static HttpResponseMessage JsonResponse(Listing listing)
    {
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(
                JsonConvert.SerializeObject(listing),
                Encoding.UTF8,
                "application/json")
        };
    }

    private static string SteamMarketPage(
        string descriptionValue,
        int price = 100,
        int fee = 15,
        bool currentFormat = false,
        string itemName = "First")
    {
        var queryData = JsonConvert.SerializeObject(new
        {
            mutations = Array.Empty<object>(),
            queries = new object[]
            {
                new
                {
                    queryKey = new object[] { "market", "description", 440, itemName },
                    state = new { data = new { appid = 440, market_hash_name = itemName } }
                },
                new
                {
                    state = new
                    {
                        data = new
                        {
                            pages = new object[]
                            {
                                new
                                {
                                    start = 0,
                                    total_count = 1,
                                    listings = new object[]
                                    {
                                        new
                                        {
                                            listingid = "listing-1",
                                            unPrice = price,
                                            unFee = fee,
                                            eCurrency = 3,
                                            description = new
                                            {
                                                appid = 440,
                                                classid = "class-1",
                                                instanceid = "instance-1",
                                                market_name = itemName,
                                                icon_url = "icon",
                                                descriptions = new object[]
                                                {
                                                    new
                                                    {
                                                        name = "attribute",
                                                        value = descriptionValue,
                                                        color = "7ea9d1"
                                                    }
                                                }
                                            },
                                            asset = new
                                            {
                                                appid = 440,
                                                contextid = "2",
                                                assetid = "asset-1",
                                                classid = "class-1",
                                                instanceid = "instance-1"
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    },
                    queryKey = new object[] { "market_item_search", new { appid = 440, strItemName = itemName } }
                }
            }
        });
        var renderContext = JsonConvert.SerializeObject(new { queryData });
        if (currentFormat)
        {
            var ssrData = JsonConvert.SerializeObject(new
            {
                renderContext = new { queryData }
            });
            return $"<!DOCTYPE html><html><script id=\"valve-ssr-data\" type=\"application/json\">{ssrData}</script></html>";
        }

        return $"<!DOCTYPE html><html><script>window.SSR.renderContext=JSON.parse({JsonConvert.SerializeObject(renderContext)});</script></html>";
    }

    private static string MarketPageWithQueries(params object[] queries)
    {
        var queryData = JsonConvert.SerializeObject(new { queries });
        var ssrData = JsonConvert.SerializeObject(new { renderContext = new { queryData } });
        return $"<!DOCTYPE html><html><script id=\"valve-ssr-data\" type=\"application/json\">{ssrData}</script></html>";
    }

    private static HttpResponseMessage MarketResponse(string body, string contentType = "application/json") =>
        new(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, contentType) };

    private const string MarketListingActionResponse = """
        {
          "data": {
            "eResult": 1,
            "start": 0,
            "total_count": 1,
            "listings": [{
              "listingid": "listing-1",
              "unPrice": 100,
              "unFee": 15,
              "eCurrency": 3,
              "description": { "appid": 440, "descriptions": [{ "value": "Sheen: Mean Green" }] },
              "asset": { "appid": 440, "contextid": "2", "assetid": "asset-1" }
            }]
          }
        }
        """;

    private sealed class ImmediateManualCheckDelay : IManualCheckDelay
    {
        public Task DelayAsync(TimeSpan delay, CancellationToken cancellationToken)
        {
            return Task.CompletedTask;
        }
    }
}
