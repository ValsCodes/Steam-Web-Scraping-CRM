using System.ComponentModel.DataAnnotations;

namespace SteamApp.Domain.Entities;

public sealed class ProductExclusion
{
    [MaxLength(450)]
    public required string UserId { get; set; }
    public long GameUrlId { get; set; }
    public long ProductId { get; set; }
    public long RunId { get; set; }
    public bool IsQueue { get; set; }
}

public sealed class DailyFeatureCount
{
    public DateOnly Day { get; set; }
    public long BatchOpens { get; set; }
    public long SelectionOpens { get; set; }
}
