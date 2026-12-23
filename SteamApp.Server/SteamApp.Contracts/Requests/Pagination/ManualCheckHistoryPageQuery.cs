namespace SteamApp.Contracts.Pagination;

public sealed record ManualCheckHistoryPageQuery : PagedQuery
{
    public long? GameId { get; init; }
    public DateTimeOffset? FromUtc { get; init; }
    public DateTimeOffset? ToUtcExclusive { get; init; }
}
