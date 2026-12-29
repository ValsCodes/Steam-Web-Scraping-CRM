namespace SteamApp.Domain.Entities;

public sealed class ManualCheckListingPreference
{
    public long PresetId { get; set; }
    public string UserId { get; set; } = string.Empty;
    public int ListingLimit { get; set; }
}
