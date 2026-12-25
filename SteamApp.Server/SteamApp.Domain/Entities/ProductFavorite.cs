namespace SteamApp.Domain.Entities;

public sealed class ProductFavorite
{
    public required string UserId { get; set; }
    public long ProductId { get; set; }
}
