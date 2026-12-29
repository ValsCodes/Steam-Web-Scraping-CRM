using SteamApp.Contracts.AutomaticQueue;

namespace SteamApp.Contracts.ManualCheck;

public sealed class ManualCheckRunRequestDto
{
    [System.ComponentModel.DataAnnotations.Range(1, int.MaxValue)]
    public int? ListingLimit { get; set; }
    public long GameUrlId { get; set; }
    public long? SavedCombinationId { get; set; }
    public long? PresetId { get; set; }
    public ManualCheckPresetCombinationWriteDto? PresetCombination { get; set; }
    public AutomaticQueuePrivateTemplateDto? PrivateTemplate { get; set; }
    public bool BypassCache { get; set; }
    public bool CheckExcludedOnce { get; set; }
    public bool FavoritesOnly { get; set; }
    public List<long>? ProductIds { get; set; }
}
