namespace SteamApp.Contracts.Common;

public sealed record ProductTagBulkDto(long GameId, long[] ProductIds, long[] TagIds, bool Remove);
