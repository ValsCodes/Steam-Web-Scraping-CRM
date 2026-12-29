namespace SteamApp.Contracts.ManualCheck;

public sealed class ManualCheckCombinationDto
{
    public long Id { get; set; }
    public int? ListingLimit { get; set; }
    public long GameId { get; set; }
    public string Name { get; set; } = string.Empty;
    public List<ManualCheckPresetCombinationTermWriteDto> Terms { get; set; } = [];
}
