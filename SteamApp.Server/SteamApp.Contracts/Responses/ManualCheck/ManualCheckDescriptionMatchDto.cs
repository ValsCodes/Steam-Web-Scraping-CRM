namespace SteamApp.Contracts.ManualCheck;

public sealed class ManualCheckDescriptionMatchDto
{
    public string Name { get; set; } = string.Empty;
    public string Value { get; set; } = string.Empty;
    public string Color { get; set; } = string.Empty;
    public bool MatchesRule { get; set; }
    public List<int> MatchedCriterionIndexes { get; set; } = [];
}
