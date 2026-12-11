using SteamApp.Domain.Constants;
using OpenQA.Selenium;
using OpenQA.Selenium.Chrome;
using OpenQA.Selenium.Support.UI;
using SteamApp.Contracts.WatchItem;
using SteamApp.Application.JsonObjects;
using SteamApp.Application.Utilities;
using SteamApp.Domain.Common;
using SteamApp.Domain.Enums;
using SteamApp.Application.Abstractions.Persistence;
using SteamApp.Application.Abstractions.Services;
using System.Collections.ObjectModel;
using System.Drawing;
using System.Globalization;
using Microsoft.AspNetCore.WebUtilities;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SteamApp.Infrastructure.ExternalServices;

public class SteamService(ISteamRepository steamRepository, IHttpClientFactory httpClientFactory) : ISteamService
{
    public const string HttpClientName = "SteamScraping";
    private const int LegacySearchPageSize = 10;

    public async Task<IEnumerable<WatchItemDto>> ScrapePage(long gamerUrlId, short page, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var gameUrl = await steamRepository.GetGameUrl(gamerUrlId);

        if (gameUrl == null || !IsBatchScrapingMode(gameUrl.ScrapingModeId))
        {
            throw new Exception("Game URL is missing or not configured for Batch Scraping.");
        }

        if (gameUrl.PartialUrl == null || !gameUrl.PartialUrl.Contains("{0}"))
        {
            throw new Exception("Game URL Partial URL is missing or does not contain a placeholder for page number.");
        }

        var url = string.Format(gameUrl.PartialUrl, page);

        var result = await SearchMarketAsync(SteamScrapeDestination.RequireMarketUrl(url), page, cancellationToken);

        return result.OrderBy(x => x.Price);
    }


    // Legacy Public API search.
    public async Task<IEnumerable<WatchItemDto>> ScrapeFromPublicApi(long gameUrlId, short page, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (page < 0 || page > 500)
        {
            throw new ArgumentOutOfRangeException("Page is either negative or greater than 500.");
        }

        var gameUrl = await steamRepository.GetGameUrl(gameUrlId);

        if (gameUrl == null || !IsPublicApiScrapingMode(gameUrl.ScrapingModeId))
        {
            throw new Exception("Game URL is not configured for public API Scrape.");
        }

        //var url = $"{Constants.JSON_100_LISTINGS_URL_PART_1}{page}{Constants.JSON_100_LISTINGS_URL_PART_2}";

        var url = string.Format($"{gameUrl.PartialUrl}", page);
        var filteredResult = await GetResultsFromUrl(SteamScrapeDestination.RequireMarketUrl(url), cancellationToken);

        var imageUrlBase = "https://community.akamai.steamstatic.com/economy/image/{0}/62fx62f";

        return [.. filteredResult.OrderBy(x => x.SellPrice).Select(x =>
        {
            var iconUrl = x.AssetDescription?.IconUrl;

            return new WatchItemDto
            {
                Name = x.Name,
                Price = x.SellPrice / 100,
                Quantity = x.SellListings,
                ImageUrl = string.IsNullOrWhiteSpace(iconUrl)
                    ? null
                    : string.Format(imageUrlBase, iconUrl)
            };
        })];
    }

    // Legacy PixelBatch scraping.
    public async Task<IEnumerable<WatchItemDto>> ScrapeWithPixels(long gameUrlId, short page, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!OperatingSystem.IsWindowsVersionAtLeast(6, 1))
        {
            throw new PlatformNotSupportedException("Pixel scraping uses System.Drawing and is only supported on Windows.");
        }

        if (page < 0 || page > 500)
        {
            throw new ArgumentOutOfRangeException("Page is either negative or greater than 500.");
        }

        var gameUrl = await steamRepository.GetGameUrl(gameUrlId);

        if (gameUrl == null || !IsPixelScrapingMode(gameUrl.ScrapingModeId))
        {
            throw new Exception("Game URL is not configured for public API Scrape.");
        }

        if (gameUrl.PixelImageWidth == null || gameUrl.PixelX == null)
        {
            gameUrl.PixelX = 450;
            gameUrl.PixelImageWidth = 62; // default values, can be updated later if needed
        }

        if (gameUrl.PixelImageHeight == null || gameUrl.PixelY == null)
        {
            gameUrl.PixelY = 50;
            gameUrl.PixelImageHeight = 62; // default values, can be updated later if needed
        }

        var url = string.Format($"{gameUrl.PartialUrl}", page);
        var destination = SteamScrapeDestination.RequireMarketUrl(url);

        var options = new ChromeOptions();

        options.AddArgument("--headless");
        options.AddArgument("--disable-gpu");
        options.AddArgument("--disable-dev-shm-usage");

        SteamScrapeDestination.ConfigureBrowser(options);
        options.UnhandledPromptBehavior = UnhandledPromptBehavior.AcceptAndNotify;


        var results = new List<WatchItemDto>();

        cancellationToken.ThrowIfCancellationRequested();
        using var driver = new ChromeDriver(options);
        driver.Manage().Timeouts().PageLoad = TimeSpan.FromSeconds(30);

        await SteamScrapeDestination.RestrictBrowserRequestsAsync(driver);
        cancellationToken.ThrowIfCancellationRequested();
        driver.Navigate().GoToUrl(destination);

        // Add Cookie to redirect to old site
        var cookie = new Cookie(
        name: "bMarketOptOut",
        value: "1",
        path: "/market",
        expiry: DateTime.UtcNow.AddDays(7));

        driver.Manage().Cookies.AddCookie(cookie);

        cancellationToken.ThrowIfCancellationRequested();
        driver.Navigate().Refresh();

        var wait = new WebDriverWait(driver, TimeSpan.FromSeconds(30));
        wait.Until(browser =>
        {
            cancellationToken.ThrowIfCancellationRequested();
            return browser.FindElement(By.XPath($"//a[starts-with(@id, '{Constants.RESULTLINK}')]"));
        });

        ReadOnlyCollection<IWebElement> listingAnchors =
            driver.FindElements(By.XPath($"//a[starts-with(@id, '{Constants.RESULTLINK}')]"));

        foreach (var anchor in listingAnchors)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var listing = ParseListingFromAnchor(anchor);
            listing.PageUrl = url;

            string srcImage = listing.ImageUrl!.Replace($"/{gameUrl.PixelImageWidth}fx{gameUrl.PixelImageHeight}f", string.Empty);

            using var client = httpClientFactory.CreateClient(HttpClientName);
            byte[] bytes = await client.GetByteArrayAsync(SteamScrapeDestination.RequireAssetUrl(srcImage), cancellationToken);

            using var ms = new MemoryStream(bytes);
            using Bitmap bmp = new(ms);

            // TODO add pixel location
            //Color? pixelValue = bmp.GetPixel(gameUrl.PixelX., gameUrl.PixelY!.Value);
            Color pixelValue = bmp.GetPixel(gameUrl.PixelX!.Value, gameUrl.PixelY!.Value);

            var colorMatch = gameUrl.GameUrlsPixels.FirstOrDefault(x => x.Pixel.RedValue == pixelValue.R && 
                x.Pixel.BlueValue == pixelValue.B &&
                x.Pixel.GreenValue == pixelValue.G);

            if (colorMatch != null)
            {
                listing.IsPainted = true;
                listing.PixelName = colorMatch.Pixel.Name;
                listing.RedValue = colorMatch.Pixel.RedValue;
                listing.BlueValue = colorMatch.Pixel.BlueValue;
                listing.GreenValue = colorMatch.Pixel.GreenValue;
            }

            results.Add(listing);
        }

        return results;
    }

    #region Not Done
    //public async Task<WatchItemDto> ScrapeProductPixels(long gameId, string productName)
    //{
    //    productName = productName.Trim();
    //    if (string.IsNullOrEmpty(productName))
    //    {
    //        throw new ArgumentNullException("Product Name is null or empty.");
    //    }

    //    if (productName.Length > 200)
    //    {
    //        throw new ArgumentOutOfRangeException("Name is too long.");
    //    }

    //    var game = await steamRepository.GetGame(gameId);

    //    if (game == null)
    //    {
    //        throw new Exception("Game not found.");
    //    }

    //    var encodedProductName = UrlUtilities.UrlEncode(productName);

    //    //var url = $"{Constants.FIRST_PAGE_URL_PART_1}{encodedProductName}{Constants.FIRST_PAGE_URL_PART_2}";

    //    var url = string.Format(Constants.STEAM_GAME_LISTING_URL, game.InternalId, encodedProductName);

    //    var jsonResponse = await HttpUtilities.GetHttpResposeAsync(url);

    //    var jsonString = JsonUtilities.FormatJsonStringForDeserialization(jsonResponse);

    //    var result = JsonUtilities.DeserializeFormattedJsonString<Listing>(jsonString);

    //    var resultAssets = result?.Assets?.FirstOrDefault().Value?.FirstOrDefault().Value?.FirstOrDefault().Value; // assets/440/2/ first

    //    var descriptions = resultAssets!.Descriptions?.Where(x => x.Value != null);

    //    var listingResult = new WatchItemDto
    //    {
    //        Name = resultAssets.Name
    //    };

    //    if (resultAssets != null)
    //    {
    //        var pixel = descriptions!.FirstOrDefault(x => x.Value.StartsWith("Paint Color:"))?.Value;
    //        if (pixel != null)
    //        {
    //            listingResult.IsPainted = true;
    //            listingResult.PaintText = pixel.Replace("Paint Color:", string.Empty).Trim();
    //            listingResult.IsGoodPaint = game.Pixels.Any(x => string.Equals(x.Name, listingResult.PaintText, StringComparison.OrdinalIgnoreCase));
    //        }
    //    }

    //    return listingResult;
    //}

    // Get Pixel info from image source
    //public async Task<string> GetPixelInfoFromSource(long gamerUrlId, string srcUrl)
    //{
    //    var gameUrl = await steamRepository.GetGameUrl(gamerUrlId);

    //    if (gameUrl == null || !IsPixelScrapingMode(gameUrl.ScrapingModeId) || gameUrl.PixelX == null || gameUrl.PixelY == null)
    //    {
    //        throw new Exception("Game URL is not configured for pixel scrape or pixel coordinates are missing.");
    //    }

    //    if (gameUrl.PixelImageWidth == null || gameUrl.PixelImageHeight == null)
    //    {
    //        gameUrl.PixelImageWidth = 62; // default values, can be updated later if needed
    //        gameUrl.PixelImageHeight = 62; // default values, can be updated later if needed
    //    }

    //    string srcImage = srcUrl.Replace($"/{gameUrl.PixelImageWidth}fx{gameUrl.PixelImageHeight}f", string.Empty);

    //    var result = new StringBuilder();

    //    using (HttpClient client = new())
    //    {
    //        byte[] bytes = await client.GetByteArrayAsync(srcImage);

    //        using var ms = new MemoryStream(bytes);
    //        using Bitmap bmp = new(ms);


    //        Color c = bmp.GetPixel(gameUrl.PixelX.Value, gameUrl.PixelY.Value);


    //        result.AppendLine(c.Name);
    //        result.AppendLine($"R - {c.R}, G - {c.G}, B - {c.B}");
    //    }

    //    return result.ToString();
    //}
    #endregion

    #region Private Methods
    private static bool IsBatchScrapingMode(long? scrapingModeId)
    {
        return scrapingModeId == (long)ScrapingModeEnum.Batch ||
               scrapingModeId == (long)ScrapingModeEnum.PixelBatch;
    }

    private static bool IsPixelScrapingMode(long? scrapingModeId)
    {
        return scrapingModeId == (long)ScrapingModeEnum.PixelBatch;
    }

    private static bool IsPublicApiScrapingMode(long? scrapingModeId)
    {
        return scrapingModeId == (long)ScrapingModeEnum.PublicApi;
    }

    public static double ParseSteamPrice(IWebElement el, bool preferCentsAttribute)
    {
        if (preferCentsAttribute)
        {
            string? centsRaw = el.GetAttribute("data-price-final");
            if (!string.IsNullOrWhiteSpace(centsRaw) &&
                long.TryParse(centsRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out long cents))
            {
                return cents / 100.0;
            }
        }

        var text = (el.Text ?? string.Empty).Trim();
        return TryParseSteamPriceText(text, out var value)
            ? value
            : throw new Exception($"Could not parse price text: '{text}'");
    }

    private static bool TryParseSteamPriceText(string text, out double value)
    {
        if (text.Contains("Free To Play", StringComparison.OrdinalIgnoreCase))
        {
            value = 0.0;
            return true;
        }

        // Keep only digits and decimal separators
        string cleaned = new([.. text.Where(c => char.IsDigit(c) || c == ',' || c == '.')]);

        // Normalize to invariant decimal format
        if (cleaned.Contains(',') && !cleaned.Contains('.'))
        {
            cleaned = cleaned.Replace(',', '.');
        }
        else
        {
            cleaned = cleaned.Replace(",", "");
        }

        return double.TryParse(cleaned, NumberStyles.Number, CultureInfo.InvariantCulture, out value);
    }

    private async Task<IEnumerable<WatchItemDto>> SearchMarketAsync(Uri url, short page, CancellationToken cancellationToken)
    {
        if (!url.AbsolutePath.TrimEnd('/').Equals("/market/search", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Batch scraping requires a Steam Community Market search URL.");
        }

        var parameters = BuildSearchParameters(url, page);
        var actionUri = SteamMarketActions.CreateUri("Search", [parameters], url);
        using var request = SteamMarketActions.CreateRequest(actionUri);
        request.Headers.AcceptLanguage.ParseAdd("en-US, en;q=0.9");

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        using var client = httpClientFactory.CreateClient(HttpClientName);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        response.EnsureSuccessStatusCode();

        var payload = await SteamMarketActions.ReadPayloadAsync(response.Content, timeout.Token);
        JObject data;
        try
        {
            data = SteamMarketActions.ReadData(payload);
        }
        catch (JsonException)
        {
            throw new InvalidOperationException("Steam returned malformed market search data.");
        }

        if (!int.TryParse(data["eResult"]?.ToString(), out var result) || result != SteamMarketActions.Success)
        {
            throw new InvalidOperationException($"Steam's market search returned an unsuccessful result ({result}).");
        }

        if (data["start"]?.ToString() != parameters["start"]?.ToString() || data["results"] is not JArray rows)
        {
            throw new InvalidOperationException("Steam returned incomplete or mismatched market search data.");
        }

        var items = new List<WatchItemDto>(rows.Count);
        foreach (var row in rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            items.Add(ParseSearchResult(row));
        }

        return items;
    }

    private static JObject BuildSearchParameters(Uri url, short page)
    {
        var query = QueryHelpers.ParseQuery(url.Query);
        var appId = ReadSearchNumber(query.GetValueOrDefault("appid"), "appid");
        var legacyCategoryPrefix = appId.HasValue ? $"{appId.Value}_" : null;
        var filters = new JObject();
        foreach (var (key, values) in query)
        {
            const string categoryPrefix = "category_";
            if (!key.StartsWith(categoryPrefix, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            var category = key[categoryPrefix.Length..].TrimEnd('[', ']');
            var isLegacy = legacyCategoryPrefix is not null &&
                category.StartsWith(legacyCategoryPrefix, StringComparison.Ordinal);
            if (isLegacy)
            {
                category = category[legacyCategoryPrefix!.Length..];
            }

            foreach (var value in values.OfType<string>())
            {
                if (string.IsNullOrWhiteSpace(value) || value == "any")
                {
                    continue;
                }

                var tag = isLegacy && value.StartsWith("tag_", StringComparison.Ordinal) ? value[4..] : value;
                if (filters[category] is not JArray tags)
                {
                    tags = [];
                    filters[category] = tags;
                }

                tags.Add(tag);
            }
        }

        var count = ReadSearchNumber(query.GetValueOrDefault("count"), "count") ?? LegacySearchPageSize;
        var start = ReadSearchNumber(query.GetValueOrDefault("start"), "start");
        var fragment = url.Fragment.StartsWith("#p", StringComparison.OrdinalIgnoreCase)
            ? url.Fragment[2..].Split('_', 3)
            : [];
        if (start is null)
        {
            var searchPage = ReadSearchNumber(query.GetValueOrDefault("page"), "page")
                ?? ReadSearchNumber(query.GetValueOrDefault("p"), "p")
                ?? ReadSearchNumber(fragment.ElementAtOrDefault(0), "page");

            start = checked(Math.Max((searchPage ?? page) - 1, 0) * count);
        }

        var parameters = new JObject
        {
            ["start"] = start.Value,
            ["count"] = count,
            ["filters"] = filters,
            ["accessoryFilters"] = new JObject()
        };
        if (appId.HasValue)
        {
            parameters["appid"] = appId.Value;
        }

        if (query.TryGetValue("q", out var searchText) && !string.IsNullOrWhiteSpace(searchText))
        {
            parameters["strQuery"] = searchText.ToString();
            if (query.GetValueOrDefault("descriptions") == "1")
            {
                parameters["bSearchDescriptions"] = true;
            }
        }

        var price = new JObject();
        var currency = ReadSearchNumber(query.GetValueOrDefault("price_currency"), "price_currency")
            ?? ReadSearchNumber(query.GetValueOrDefault("currency"), "currency");
        if (currency.HasValue)
        {
            price["eCurrency"] = currency.Value;
        }

        if (ReadSearchNumber(query.GetValueOrDefault("price_min"), "price_min") is { } minimum)
        {
            price["unMin"] = minimum;
        }

        if (ReadSearchNumber(query.GetValueOrDefault("price_max"), "price_max") is { } maximum)
        {
            price["unMax"] = maximum;
        }

        if (price.HasValues)
        {
            parameters["price"] = price;
        }

        var sortColumn = query.GetValueOrDefault("sort_column").FirstOrDefault() ?? fragment.ElementAtOrDefault(1);
        var sort = ReadSearchNumber(query.GetValueOrDefault("sort"), "sort") ?? (sortColumn switch
        {
            "name" => 1,
            "quantity" => 2,
            "price" => 3,
            "popular" => 4,
            _ => (int?)null
        });
        if (sort.HasValue)
        {
            parameters["sort"] = sort.Value;
            var sortDirection = query.GetValueOrDefault("sort_dir").FirstOrDefault() ?? fragment.ElementAtOrDefault(2);
            var direction = ReadSearchNumber(query.GetValueOrDefault("dir"), "dir") ?? (sortDirection switch
            {
                "asc" => 1,
                "desc" => 2,
                _ => (int?)null
            });
            if (direction.HasValue)
            {
                parameters["direction"] = direction.Value;
            }
        }

        return parameters;
    }

    private static int? ReadSearchNumber(string? value, string parameter)
    {
        if (string.IsNullOrEmpty(value))
        {
            return null;
        }

        if (!int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number) ||
            (number == 0 && parameter == "count"))
        {
            throw new InvalidOperationException($"The Steam search URL has an invalid {parameter} parameter.");
        }

        return number;
    }

    private static WatchItemDto ParseSearchResult(JToken token)
    {
        if (token is not JObject row ||
            row["asset_description"] is not JObject description ||
            row["strHash"] is not JValue { Value: string hash } || string.IsNullOrWhiteSpace(hash) ||
            row["strMinSellSubtotal"] is not JValue { Value: string price } ||
            !TryParseSteamPriceText(price, out var amount) ||
            !int.TryParse(description["appid"]?.ToString(), out var appId) || appId <= 0 ||
            !short.TryParse(row["cSellOrders"]?.ToString(), out var quantity) || quantity < 0)
        {
            throw new InvalidOperationException("Steam returned an incomplete market search result.");
        }

        var name = (description["market_hash_name"] as JValue)?.Value as string ?? hash;
        var listingName = (description["market_bucket_group_id"] as JValue)?.Value as string;
        if (string.IsNullOrWhiteSpace(listingName))
        {
            listingName = name;
        }

        var icon = (description["icon_url"] as JValue)?.Value as string;
        return new WatchItemDto
        {
            Name = name,
            Price = amount,
            Quantity = quantity,
            ListingUrl = $"https://steamcommunity.com/market/listings/{appId}/{Uri.EscapeDataString(listingName)}",
            ImageUrl = string.IsNullOrWhiteSpace(icon)
                ? null
                : $"https://community.akamai.steamstatic.com/economy/image/{Uri.EscapeDataString(icon)}/62fx62f"
        };
    }

    private static WatchItemDto ParseListingFromAnchor(IWebElement anchor)
    {
        var listing = new WatchItemDto
        {
            ListingUrl = anchor.GetAttribute(Constants.HREF) ?? string.Empty
        };

        // Find the main container div for the listing
        var listingDiv = anchor.FindElement(
            By.XPath($".//div[contains(@class,'{Constants.MARKET_LISTING_SEARCHRESULT}')]")
        );
        listing.Name = listingDiv.GetAttribute(Constants.DATA_HASH_NAME);

        // Extract the image URL
        var imageElem = listingDiv.FindElement(
            By.XPath($".//img[contains(@id, '{Constants.RESULT}') and contains(@id, '{Constants._IMAGE}')]")
        );
        listing.ImageUrl = imageElem.GetAttribute(Constants.SRC);

        // Extract the quantity and parse it
        var quantitySpan = listingDiv.FindElement(
            By.XPath($".//span[contains(@class,'{Constants.MARKET_LISTING_NUM_LISTING_QTY}') and @{Constants.DATA_QTY}]")
        );
        var quantityRaw = quantitySpan.GetAttribute(Constants.DATA_QTY);
        if (!short.TryParse(quantityRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var quantity))
        {
            throw new FormatException($"Could not parse listing quantity: '{quantityRaw}'");
        }

        listing.Quantity = quantity;

        // Extract the price, convert it, and assign it
        var priceSpan = listingDiv.FindElement(
            By.XPath($".//span[contains(@class,'{Constants.NORMAL_PRICE}') and @{Constants.DATA_PRICE}]")
        );
        var nonConvertedPrice = priceSpan.GetAttribute(Constants.DATA_PRICE);
        if (!double.TryParse(nonConvertedPrice, NumberStyles.Number, CultureInfo.InvariantCulture, out var priceInCents))
        {
            throw new FormatException($"Could not parse listing price: '{nonConvertedPrice}'");
        }

        listing.Price = priceInCents / 100;

        return listing;
    }

    private async Task<IEnumerable<Result>> GetResultsFromUrl(Uri url, CancellationToken cancellationToken)
    {
        using var client = httpClientFactory.CreateClient(HttpClientName);
        var jsonResponse = await client.GetStringAsync(url, cancellationToken);
        if (string.IsNullOrEmpty(jsonResponse))
        {
            throw new Exception("No JSON received or request failed.");
        }

        var jsonString = JsonUtilities.FormatJsonStringForDeserialization(jsonResponse);
        var result = JsonUtilities.DeserializeFormattedJsonString<ListingDetails>(jsonString);

        return result == null ? throw new Exception("Failed to deserialize JSON.") : (IEnumerable<Result>)result.Results!;
    }

    #endregion
}
