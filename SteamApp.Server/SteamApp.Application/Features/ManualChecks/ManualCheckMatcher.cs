using SteamApp.Contracts.ManualCheck;
using SteamApp.Application.JsonObjects;
using SteamApp.Application.Utilities;
using SteamApp.Domain.Enums;
using ManualCheckPriceRangeModeEnum = SteamApp.Contracts.Enums.ManualCheckPriceRangeModeEnum;

namespace SteamApp.Application.Features.ManualChecks;

public static class ManualCheckMatcher
{
    private const string ListingQuery = "?country=US&language=english&currency=3";

    public static bool TryBuildListingUri(string listingUrl, out Uri? listingUri)
    {
        listingUri = null;
        if (!Uri.TryCreate(listingUrl, UriKind.Absolute, out var uri) ||
            uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo.Length != 0 ||
            !IsSteamCommunityHost(uri.Host))
        {
            return false;
        }

        var segments = uri.AbsolutePath
            .Split('/', StringSplitOptions.RemoveEmptyEntries);

        if (segments.Length < 4 ||
            !string.Equals(segments[0], "market", StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(segments[1], "listings", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var listingPath = uri.GetLeftPart(UriPartial.Path).TrimEnd('/');
        listingUri = new Uri(listingPath + ListingQuery, UriKind.Absolute);
        return true;
    }

    public static string GetCanonicalListingUrl(string originalUrl, Listing listing)
    {
        if (!TryBuildListingUri(originalUrl, out _) ||
            !Uri.TryCreate(originalUrl, UriKind.Absolute, out var uri))
        {
            return originalUrl;
        }

        var segments = uri.AbsolutePath.Split('/');
        if (segments.Length < 5 || segments[1] != "market" || segments[2] != "listings" ||
            !int.TryParse(segments[3], out var appId) || appId <= 0 ||
            string.IsNullOrEmpty(segments[4]))
        {
            return originalUrl;
        }

        var name = listing.MarketHashName;
        if (string.IsNullOrWhiteSpace(name) && listing.Assets.TryGetValue(segments[3], out var contexts))
        {
            var names = contexts.Values
                .SelectMany(assets => assets.Values)
                .Select(asset => asset.MarketHashName)
                .Where(assetName => !string.IsNullOrWhiteSpace(assetName))
                .Distinct(StringComparer.Ordinal)
                .Take(2)
                .ToArray();
            name = names.Length == 1 ? names[0] : null;
        }

        if (string.IsNullOrWhiteSpace(name) || name is "." or "..")
        {
            return originalUrl;
        }

        return ReplaceListingName(uri, name);
    }

    public static string ReplaceListingName(Uri listingUri, string marketHashName)
    {
        var segments = listingUri.AbsolutePath.Split('/');
        segments[4] = UrlUtilities.UrlEncode(marketHashName);
        return listingUri.GetLeftPart(UriPartial.Authority) + string.Join('/', segments) +
            listingUri.Query + listingUri.Fragment;
    }

    public static ManualCheckProductResultDto? MatchProduct(
        ManualCheckProductInputDto product,
        Listing listing,
        IReadOnlyList<ManualCheckCriterionDto> criteria,
        int listingLimit)
    {
        return MatchProduct(product, listing, criteria, listingLimit, out _);
    }

    public static ManualCheckProductResultDto? MatchProduct(
        ManualCheckProductInputDto product,
        Listing listing,
        IReadOnlyList<ManualCheckCriterionDto> criteria,
        int listingLimit,
        out long? lowestCheckedPriceMinorUnits)
    {
        return MatchProduct(
            product,
            listing,
            criteria,
            listingLimit,
            out lowestCheckedPriceMinorUnits,
            out _);
    }

    public static ManualCheckProductResultDto? MatchProduct(
        ManualCheckProductInputDto product,
        Listing listing,
        IReadOnlyList<ManualCheckCriterionDto> criteria,
        int listingLimit,
        out long? lowestCheckedPriceMinorUnits,
        out List<ManualCheckAssetCheckDto> checkedAssets)
    {
        lowestCheckedPriceMinorUnits = null;
        checkedAssets = [];
        if (listingLimit < 1)
        {
            throw new ArgumentOutOfRangeException(nameof(listingLimit), "Listing limit must be positive.");
        }

        var matchedAssets = new List<ManualCheckAssetMatchDto>();
        var listingInfo = listing.ListingInfo ?? new Dictionary<string, ListingInfo>();
        var pricedListings = listingInfo
            .Select(entry => new
            {
                ListingId = string.IsNullOrWhiteSpace(entry.Value.ListingId)
                    ? entry.Key
                    : entry.Value.ListingId,
                Info = entry.Value,
                BuyerTotal = GetBuyerTotal(entry.Value)
            })
            .Where(entry =>
                entry.BuyerTotal > 0 &&
                entry.Info.Asset is { AppId: > 0 } asset &&
                !string.IsNullOrWhiteSpace(asset.ContextId) &&
                !string.IsNullOrWhiteSpace(asset.Id))
            .OrderBy(entry => entry.BuyerTotal)
            .ThenBy(entry => entry.ListingId, StringComparer.Ordinal)
            .Take(listingLimit)
            .ToList();

        if (pricedListings.Count == 0)
        {
            if (listing.TotalCount > 0 || listingInfo.Count > 0)
            {
                throw new InvalidOperationException(
                    "Steam returned listings, but none contained usable price and asset information.");
            }

            return null;
        }

        var checkedAssetCount = 0;
        foreach (var pricedListing in pricedListings)
        {
            var assetReference = pricedListing.Info.Asset!;
            var appId = assetReference.AppId.ToString();
            var contextId = assetReference.ContextId!;
            var assetId = assetReference.Id!;
            if (!TryGetAsset(listing, appId, contextId, assetId, out var asset))
            {
                continue;
            }

            if (checkedAssetCount == 0)
            {
                lowestCheckedPriceMinorUnits = pricedListing.BuyerTotal;
            }
            checkedAssetCount++;

            var criterionMatches = new bool[criteria.Count];
            var descriptions = new List<ManualCheckDescriptionMatchDto>();

            foreach (var description in asset.Descriptions ?? [])
            {
                var matchedIndexes = new List<int>();
                for (var index = 0; index < criteria.Count; index++)
                {
                    if (!Matches(description, criteria[index]))
                    {
                        continue;
                    }

                    criterionMatches[index] = true;
                    matchedIndexes.Add(index);
                }

                descriptions.Add(new ManualCheckDescriptionMatchDto
                {
                    Name = description.Name ?? string.Empty,
                    Value = description.Value ?? string.Empty,
                    Color = description.Color ?? string.Empty,
                    MatchedCriterionIndexes = matchedIndexes
                });
            }

            var qualifies = ManualCheckExpression.Evaluate(criterionMatches, criteria);

            var checkedAsset = new ManualCheckAssetCheckDto
            {
                AppId = appId,
                ContextId = contextId,
                AssetId = assetId,
                ClassId = asset.ClassId ?? string.Empty,
                InstanceId = asset.InstanceId ?? string.Empty,
                MarketName = asset.MarketName ?? string.Empty,
                IconUrl = !string.IsNullOrWhiteSpace(asset.IconUrlLarge)
                    ? asset.IconUrlLarge
                    : asset.IconUrl ?? string.Empty,
                PriceMinorUnits = pricedListing.BuyerTotal,
                PriceCurrencyCode = "EUR",
                Matched = qualifies,
                Descriptions = descriptions
            };
            checkedAssets.Add(checkedAsset);

            if (!qualifies)
            {
                continue;
            }

            matchedAssets.Add(ToMatchedAsset(checkedAsset));
        }

        if (checkedAssetCount == 0)
        {
            throw new InvalidOperationException(
                "Steam returned listings, but none contained usable price and asset information.");
        }

        if (matchedAssets.Count == 0)
        {
            return null;
        }

        return new ManualCheckProductResultDto
        {
            ProductId = product.ProductId,
            ProductName = product.ProductName,
            GameUrlId = product.GameUrlId,
            GameUrlName = product.GameUrlName,
            FullUrl = product.FullUrl,
            Tags = product.Tags,
            Rating = product.Rating,
            MatchedAssets = matchedAssets
        };
    }

    private static ManualCheckAssetMatchDto ToMatchedAsset(ManualCheckAssetCheckDto asset)
    {
        return new ManualCheckAssetMatchDto
        {
            AppId = asset.AppId,
            ContextId = asset.ContextId,
            AssetId = asset.AssetId,
            ClassId = asset.ClassId,
            InstanceId = asset.InstanceId,
            MarketName = asset.MarketName,
            IconUrl = asset.IconUrl,
            PriceMinorUnits = asset.PriceMinorUnits,
            PriceCurrencyCode = asset.PriceCurrencyCode,
            PriceRangeMatched = asset.PriceRangeMatched,
            Descriptions = asset.Descriptions
        };
    }

    public static bool MatchesPriceRange(
        long priceMinorUnits,
        ManualCheckPriceRangeDto priceRange)
    {
        return priceRange.Mode switch
        {
            ManualCheckPriceRangeModeEnum.Above => priceMinorUnits > priceRange.MinimumPriceMinorUnits!.Value,
            ManualCheckPriceRangeModeEnum.Between =>
                priceMinorUnits >= priceRange.MinimumPriceMinorUnits!.Value &&
                priceMinorUnits <= priceRange.MaximumPriceMinorUnits!.Value,
            ManualCheckPriceRangeModeEnum.Below => priceMinorUnits < priceRange.MaximumPriceMinorUnits!.Value,
            _ => throw new ArgumentOutOfRangeException(nameof(priceRange), "Unsupported price range mode.")
        };
    }

    private static long GetBuyerTotal(ListingInfo listingInfo)
    {
        if (listingInfo.ConvertedPrice > 0)
        {
            return (long)listingInfo.ConvertedPrice + listingInfo.ConvertedFee;
        }

        return (long)listingInfo.Price + listingInfo.Fee;
    }

    private static bool TryGetAsset(
        Listing listing,
        string appId,
        string contextId,
        string assetId,
        out AssetDetail asset)
    {
        if (listing.Assets is not null &&
            listing.Assets.TryGetValue(appId, out var contexts) &&
            contexts.TryGetValue(contextId, out var assets) &&
            assets.TryGetValue(assetId, out var foundAsset) &&
            foundAsset is not null)
        {
            asset = foundAsset;
            return true;
        }

        asset = null!;
        return false;
    }

    private static bool Matches(Description description, ManualCheckCriterionDto criterion)
    {
        var name = criterion.NameContains;
        var value = criterion.ValueContains;

        return (string.IsNullOrEmpty(name) || (description.Name ?? string.Empty).Contains(name, StringComparison.OrdinalIgnoreCase)) &&
               (string.IsNullOrEmpty(value) || (description.Value ?? string.Empty).Contains(value, StringComparison.OrdinalIgnoreCase));
    }

    private static bool IsSteamCommunityHost(string host)
    {
        return string.Equals(host, "steamcommunity.com", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(host, "www.steamcommunity.com", StringComparison.OrdinalIgnoreCase);
    }
}
