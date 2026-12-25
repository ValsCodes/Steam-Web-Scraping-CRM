namespace SteamApp.Contracts.GameUrlProduct;

public sealed class ProductFavoriteUpdateDto
{
    public required long[] ProductIds { get; set; }
    public required bool IsFavorite { get; set; }
}
