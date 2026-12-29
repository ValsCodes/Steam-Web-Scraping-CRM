namespace SteamApp.Domain.Entities;

public sealed class ManualCheckCombination
{
    public int? ListingLimit { get; set; }
    public long Id { get; set; }
    public string UserId { get; set; } = string.Empty;
    public long GameId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string TermsJson { get; set; } = string.Empty;
}
