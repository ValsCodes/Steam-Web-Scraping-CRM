
namespace SteamApp.Contracts.ManualCheck;

public sealed class ManualCheckSetupDto
{
    public string UserId { get; set; } = string.Empty;
    public Guid? ProductOrderRevision { get; set; }
    public long? SavedCombinationId { get; set; }
    public long? PresetId { get; set; }
    public string PresetName { get; set; } = string.Empty;
    public long GameId { get; set; }
    public string? GameName { get; set; }
    public long GameUrlId { get; set; }
    public string? GameUrlName { get; set; }

    public int ListingLimit { get; set; } = ManualCheckDefaults.ListingLimit;
    public int? OriginalPresetListingLimit { get; set; }
    public ManualCheckPriceRangeDto? PriceRange { get; set; }
    public int? CooldownMinutes { get; set; }
    public int? CooldownSeconds { get; set; }
    public bool BypassCache { get; set; }
    public bool FavoritesOnly { get; set; }
    public List<long>? CheckOnceIds { get; set; }
    // Retain skipped positions so a paused worker can resume with its original cursor.
    public List<int>? SkippedIndexes { get; set; }
    public List<long>? RequestedProductIds { get; set; }
    public ManualCheckPresetCombinationDto? PresetCombination { get; set; }
    public List<ManualCheckCriterionDto> Criteria { get; set; } = [];
    public List<ManualCheckProductInputDto> Products { get; set; } = [];
    public DateTime RequestedAtUtc { get; set; }
}
