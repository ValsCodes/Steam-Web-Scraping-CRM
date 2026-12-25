namespace SteamApp.Domain.Entities;

public sealed class ProductVote
{
    public required string UserId { get; set; }
    public long ProductId { get; set; }
    public int Score { get; set; }
}
