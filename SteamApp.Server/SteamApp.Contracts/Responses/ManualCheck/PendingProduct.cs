namespace SteamApp.Contracts.ManualCheck;

public sealed record PendingProduct(long GameUrlId, string? GameUrlName, long ProductId, string ProductName, bool Excluded, bool Skipped);
