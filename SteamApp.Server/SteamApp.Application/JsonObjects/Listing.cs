using Newtonsoft.Json;

namespace SteamApp.Application.JsonObjects
{
    public class Listing
    {
        [JsonProperty("success")]
        public bool Success { get; set; }

        [JsonProperty("start")]
        public int Start { get; set; }

        [JsonProperty("pagesize")]
        public int PageSize { get; set; }

        [JsonProperty("total_count")]
        public int TotalCount { get; set; }

        [JsonProperty("market_hash_name", NullValueHandling = NullValueHandling.Ignore)]
        public string? MarketHashName { get; set; }

        [JsonProperty("results_html")]
        public string? ResultsHtml { get; set; }

        [JsonProperty("listinginfo")]
        public IDictionary<string, ListingInfo>? ListingInfo { get; set; }

        [JsonProperty("assets")]
        public Dictionary<string, Dictionary<string, Dictionary<string, AssetDetail>>> Assets { get; set; } = [];

        [JsonProperty("currency")]
        public IList<object>? Currency { get; set; }

        [JsonProperty("hovers")]
        public string? Hovers { get; set; }

        [JsonProperty("app_data")]
        public IDictionary<string, AppData>? AppData { get; set; }
    }
}
