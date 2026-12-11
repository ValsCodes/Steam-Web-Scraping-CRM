using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SteamApp.Application.JsonObjects;
using System.Globalization;

namespace SteamApp.Infrastructure.ExternalServices.ManualChecks;

public static class SteamMarketPageParser
{
    private const string ValveSsrDataMarker = "id=\"valve-ssr-data\"";
    private const string RenderContextName = "window.SSR.renderContext";
    private const string JsonParseCall = "JSON.parse(";

    public static JArray? ReadQueries(string html)
    {
        try
        {
            var renderContext = ReadCurrentRenderContext(html) ?? ReadLegacyRenderContext(html);
            return renderContext?["queryData"] switch
            {
                JValue { Value: string json } when !string.IsNullOrWhiteSpace(json) =>
                    JObject.Parse(json)["queries"] as JArray,
                JObject queryData => queryData["queries"] as JArray,
                _ => null
            };
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static string? ReadCanonicalName(JArray queries, int appId, string requestedName)
    {
        var appIdText = appId.ToString(CultureInfo.InvariantCulture);
        foreach (var query in queries.OfType<JObject>())
        {
            if (query["queryKey"] is JArray { Count: >= 4 } key &&
                key[0]?.ToString() == "market" && key[1]?.ToString() == "description" &&
                key[2]?.ToString() == appIdText && key[3]?.ToString() == requestedName &&
                query["state"] is JObject state && state["data"] is JObject description)
            {
                return ReadCanonicalName(description, appId);
            }
        }

        return null;
    }

    public static string? ReadCanonicalName(JObject description, int appId) =>
        description["appid"]?.ToString() == appId.ToString(CultureInfo.InvariantCulture) &&
        description["market_hash_name"] is JValue { Value: string name } &&
        !string.IsNullOrWhiteSpace(name)
            ? name
            : null;

    public static Listing? ReadEmbeddedListing(JArray queries, int appId, string canonicalName)
    {
        var appIdText = appId.ToString(CultureInfo.InvariantCulture);
        foreach (var query in queries.OfType<JObject>())
        {
            if (query["queryKey"] is JArray { Count: >= 2 } key &&
                key[0]?.ToString() == "market_item_search" && key[1] is JObject parameters &&
                parameters["appid"]?.ToString() == appIdText &&
                parameters["strItemName"]?.ToString() == canonicalName &&
                query["state"] is JObject state && state["data"] is JObject data &&
                data["pages"] is JArray pages)
            {
                return ReadListingPages(pages);
            }
        }

        return null;
    }

    public static Listing? ReadActionListing(JObject page) =>
        page["eResult"]?.ToString() == "1" ? ReadListingPages([page]) : null;

    private static Listing? ReadListingPages(IEnumerable<JToken> pages)
    {
        var listing = new Listing
        {
            Success = true,
            ListingInfo = new Dictionary<string, ListingInfo>()
        };
        var firstPage = true;
        try
        {
            foreach (var token in pages)
            {
                if (token is not JObject page ||
                    (page["eResult"] is { } result && result.ToString() != "1") ||
                    !int.TryParse(page["start"]?.ToString(), out var start) || start < 0 ||
                    !int.TryParse(page["total_count"]?.ToString(), out var totalCount) || totalCount < 0 ||
                    page["listings"] is not JArray rows ||
                    (totalCount == 0 && rows.Count != 0))
                {
                    return null;
                }

                if (firstPage)
                {
                    listing.Start = start;
                    listing.TotalCount = totalCount;
                    firstPage = false;
                }

                foreach (var row in rows.OfType<JObject>())
                {
                    AddAsset(listing, row);
                }
            }
        }
        catch (Exception exception) when (exception is JsonException or FormatException or OverflowException or InvalidCastException or ArgumentException)
        {
            return null;
        }

        listing.PageSize = listing.ListingInfo.Count;
        return !firstPage && (listing.TotalCount == 0 || listing.PageSize > 0) ? listing : null;
    }

    private static JObject? ReadCurrentRenderContext(string html)
    {
        var markerIndex = html.IndexOf(ValveSsrDataMarker, StringComparison.Ordinal);
        if (markerIndex < 0)
        {
            return null;
        }

        var contentStart = html.IndexOf('>', markerIndex);
        if (contentStart < 0)
        {
            return null;
        }

        var contentEnd = html.IndexOf("</script>", contentStart, StringComparison.OrdinalIgnoreCase);
        if (contentEnd < 0)
        {
            return null;
        }

        var ssrData = JObject.Parse(html[(contentStart + 1)..contentEnd]);
        return ssrData["renderContext"] as JObject;
    }

    private static JObject? ReadLegacyRenderContext(string html)
    {
        var contextIndex = html.IndexOf(RenderContextName, StringComparison.Ordinal);
        if (contextIndex < 0)
        {
            return null;
        }

        var parseIndex = html.IndexOf(JsonParseCall, contextIndex, StringComparison.Ordinal);
        if (parseIndex < 0)
        {
            return null;
        }

        using var textReader = new StringReader(html[(parseIndex + JsonParseCall.Length)..]);
        using var jsonReader = new JsonTextReader(textReader);
        return jsonReader.Read() &&
               jsonReader.TokenType == JsonToken.String &&
               jsonReader.Value is string contextJson
            ? JObject.Parse(contextJson)
            : null;
    }

    private static void AddAsset(Listing listing, JObject sellListing)
    {
        var description = sellListing["description"] as JObject;
        var asset = sellListing["asset"] as JObject;
        if (description is null || asset is null)
        {
            return;
        }

        var appId = (asset.Value<int?>("appid") ?? description.Value<int?>("appid"))?.ToString();
        var contextId = asset.Value<string>("contextid");
        var listingId = sellListing.Value<string>("listingid");
        var assetId = asset.Value<string>("assetid")
            ?? asset.Value<string>("id")
            ?? listingId;
        if (string.IsNullOrWhiteSpace(appId) ||
            string.IsNullOrWhiteSpace(contextId) ||
            string.IsNullOrWhiteSpace(assetId) ||
            string.IsNullOrWhiteSpace(listingId))
        {
            return;
        }

        listing.ListingInfo![listingId] = new ListingInfo
        {
            ListingId = listingId,
            Price = sellListing.Value<int?>("unPrice") ?? 0,
            Fee = sellListing.Value<int?>("unFee") ?? 0,
            PublisherFeeApp = sellListing.Value<int?>("publisherFeeApp") ?? 0,
            CurrencyId = sellListing.Value<int?>("eCurrency") ?? 0,
            SteamFee = sellListing.Value<int?>("unSteamFee") ?? 0,
            PublisherFee = sellListing.Value<int?>("unPublisherFee") ?? 0,
            Asset = new Asset
            {
                AppId = int.TryParse(appId, out var assetAppId) ? assetAppId : 0,
                ContextId = contextId,
                Id = assetId,
                Amount = asset["amount"]?.ToString()
            }
        };

        if (!listing.Assets.TryGetValue(appId, out var contexts))
        {
            contexts = [];
            listing.Assets[appId] = contexts;
        }

        if (!contexts.TryGetValue(contextId, out var assets))
        {
            assets = [];
            contexts[contextId] = assets;
        }

        assets[assetId] = new AssetDetail
        {
            AppId = int.TryParse(appId, out var numericAppId) ? numericAppId : 0,
            ContextId = contextId,
            Id = assetId,
            ClassId = asset.Value<string>("classid") ?? description.Value<string>("classid") ?? string.Empty,
            InstanceId = asset.Value<string>("instanceid") ?? description.Value<string>("instanceid") ?? string.Empty,
            IconUrl = description.Value<string>("icon_url") ?? string.Empty,
            IconUrlLarge = description.Value<string>("icon_url_large") ?? string.Empty,
            Name = description.Value<string>("name") ?? string.Empty,
            Type = description.Value<string>("type") ?? string.Empty,
            MarketName = description.Value<string>("market_name") ?? string.Empty,
            MarketHashName = description.Value<string>("market_hash_name") ?? string.Empty,
            Descriptions = description["descriptions"]?.ToObject<List<Description>>() ?? []
        };
    }
}
