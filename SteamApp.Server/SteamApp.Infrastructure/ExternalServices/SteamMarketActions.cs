using Microsoft.AspNetCore.WebUtilities;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SteamApp.Infrastructure.ExternalServices;

internal static class SteamMarketActions
{
    public const string Path = "/market/actions";
    public const int Success = 1;
    public const int Busy = 10;
    public const int RateLimitExceeded = 84;

    private const int MaxResponseBytes = 8 * 1024 * 1024;
    private static readonly string[] _localeParameters = ["country", "language", "currency"];

    public static Uri CreateUri(string action, object[] arguments, Uri source)
    {
        var parameters = new Dictionary<string, string?>
        {
            ["q"] = action,
            ["qp"] = JsonConvert.SerializeObject(arguments)
        };
        var sourceQuery = QueryHelpers.ParseQuery(source.Query);
        foreach (var name in _localeParameters)
        {
            if (sourceQuery.TryGetValue(name, out var value))
            {
                parameters[name] = value.ToString();
            }
        }

        return new Uri(QueryHelpers.AddQueryString($"https://steamcommunity.com{Path}", parameters));
    }

    public static HttpRequestMessage CreateRequest(Uri uri)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, uri);
        if (uri.AbsolutePath == Path)
        {
            request.Headers.Add("x-valve-request-type", "queryAction");
            request.Headers.Accept.ParseAdd("application/json");
        }

        return request;
    }

    public static async Task<string> ReadPayloadAsync(HttpContent content, CancellationToken cancellationToken)
    {
        await content.LoadIntoBufferAsync(MaxResponseBytes, cancellationToken);
        return await content.ReadAsStringAsync(cancellationToken);
    }

    public static JObject ReadData(string payload) =>
        JObject.Parse(payload)["data"] as JObject
        ?? throw new JsonSerializationException("Steam's market action returned no data object.");
}
