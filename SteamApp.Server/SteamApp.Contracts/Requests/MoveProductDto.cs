namespace SteamApp.Contracts.GameUrlProduct;

public sealed record MoveProductDto(long ProductId, int Position, long[] PreviousOrder);
