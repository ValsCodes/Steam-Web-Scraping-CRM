using System.Data;
using Microsoft.EntityFrameworkCore;
using Newtonsoft.Json;
using SteamApp.Application.DTOs.AutomaticQueue;
using SteamApp.Contracts.ManualCheck;
using SteamApp.Domain.Entities;
using SteamApp.Domain.Enums;
using SteamApp.Infrastructure.Serialization;

namespace SteamApp.Infrastructure.Persistence.Repositories;

public sealed partial class ManualCheckDataService
{
    // Run zero is the user's saved list preference. Positive IDs belong to one run.
    public async Task<List<long>> ExclusionsAsync(string userId, long listId, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        return await db.ProductExclusions
            .Where(x => x.UserId == userId && x.GameUrlId == listId && x.RunId == 0)
            .Select(x => x.ProductId).ToListAsync(cancellationToken);
    }

    public async Task RestoreAsync(string userId, long listId, long productId, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        var preference = await db.ProductExclusions.FindAsync([userId, listId, productId, false, 0L], cancellationToken);
        if (preference is not null)
        {
            db.Remove(preference);
            await db.SaveChangesAsync(cancellationToken);
        }
    }

    private static void ApplyPersonalOrder(ManualCheckSetupDto setup, int cursor, Guid revision, string order)
    {
        var ids = JsonConvert.DeserializeObject<long[]>(order) ?? [];
        var positions = ids.Select((id, rank) => (id, rank)).ToDictionary(x => x.id, x => x.rank);
        setup.Products = setup.Products.Take(cursor)
            .Concat(setup.Products.Skip(cursor).OrderBy(x => positions.GetValueOrDefault(x.ProductId, int.MaxValue)))
            .ToList();
        setup.ProductOrderRevision = revision;
    }

    public async Task<bool> ClaimAndSkipAsync(long runId, int index, ManualCheckSetupDto setup, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = db.Database.IsRelational()
                ? await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken)
                : null;
            var run = await db.ManualCheckRuns.SingleAsync(x => x.Id == runId, cancellationToken);
            var queueId = await db.AutomaticQueueRunBlocks.Where(x => x.ManualCheckRunId == runId)
                .Select(x => (long?)x.AutomaticQueueRunId).SingleOrDefaultAsync(cancellationToken);
            var scopeId = queueId ?? runId;
            var snapshot = DeserializeSetup(run.SetupJson);
            setup.ListingLimit = snapshot.ListingLimit;
            var preference = await db.ProductListOrders.AsNoTracking()
                .Where(x => x.UserId == run.UserId && x.GameUrlId == run.GameUrlId)
                .Select(x => new { x.Revision, Order = x.Revision == snapshot.ProductOrderRevision ? null : x.ProductIdsJson })
                .SingleOrDefaultAsync(cancellationToken);
            if (preference?.Order is { } order)
            {
                ApplyPersonalOrder(snapshot, index, preference.Revision, order);
                run.SetupJson = JsonConvert.SerializeObject(snapshot, ContractJsonResolver.PersistenceSettings);
            }

            var productId = snapshot.Products[index].ProductId;
            var overrideSaved = snapshot.CheckOnceIds?.Contains(productId) == true;
            var skip = await db.ProductExclusions.AnyAsync(x => x.UserId == run.UserId &&
                x.GameUrlId == run.GameUrlId && x.ProductId == productId &&
                ((x.RunId == 0 && !overrideSaved) || (x.IsQueue == queueId.HasValue && x.RunId == scopeId)), cancellationToken);
            run.ClaimedProducts = index + 1;
            if (skip)
            {
                snapshot.SkippedIndexes ??= [];
                snapshot.SkippedIndexes.Add(index);
                run.SetupJson = JsonConvert.SerializeObject(snapshot, ContractJsonResolver.PersistenceSettings);
                run.SkippedProducts++;
                run.CheckedProducts = index + 1;
            }
            await db.SaveChangesAsync(cancellationToken);
            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken);
            }
            // A requeue can change both the next product and the length of the live run.
            setup.Products = snapshot.Products;
            setup.SkippedIndexes = snapshot.SkippedIndexes;
            return skip;
        });
    }

    public async Task<List<PendingProduct>> PendingAsync(string userId, long id, bool isQueue, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        return await ReadPendingAsync(db, userId, id, isQueue, cancellationToken);
    }

    private static async Task<List<PendingProduct>> ReadPendingAsync(
        ApplicationDbContext db, string userId, long id, bool isQueue, CancellationToken cancellationToken, bool includeSkipped = true)
    {
        var setups = new List<(ManualCheckSetupDto Setup, int Cursor)>();
        if (isQueue)
        {
            var blocks = await db.AutomaticQueueRunBlocks.AsNoTracking()
                .Where(x => x.AutomaticQueueRunId == id && x.AutomaticQueueRun.UserId == userId &&
                    x.AutomaticQueueRun.Status <= AutomaticQueueRunStatusEnum.Paused &&
                    x.Status <= AutomaticQueueBlockRunStatusEnum.Paused)
                .OrderBy(x => x.SortOrder)
                .Select(x => new { x.SetupJson, Child = x.ManualCheckRunId }).ToListAsync(cancellationToken);
            foreach (var block in blocks)
            {
                if (block.Child is long child)
                {
                    await AddRunAsync(child);
                }
                else if (JsonConvert.DeserializeObject<AutomaticQueueRunBlockSetupDto>(
                    block.SetupJson, ContractJsonResolver.PersistenceSettings)?.ManualCheckSetup is { } setup)
                {
                    setups.Add((setup, 0));
                }
            }
        }
        else
        {
            await AddRunAsync(id);
        }

        async Task AddRunAsync(long childId)
        {
            var run = await db.ManualCheckRuns.AsNoTracking()
                .Where(x => x.UserId == userId && x.Id == childId &&
                    (isQueue || x.AutomaticQueueRunBlock == null) &&
                    (x.Status == ManualCheckRunStatusEnum.Queued || x.Status == ManualCheckRunStatusEnum.Running ||
                     x.Status == ManualCheckRunStatusEnum.Paused || x.Status == ManualCheckRunStatusEnum.PauseRequested))
                .Select(x => new { x.SetupJson, x.CheckedProducts, x.ClaimedProducts }).SingleOrDefaultAsync(cancellationToken);
            if (run is not null)
            {
                var setup = DeserializeSetup(run.SetupJson);
                if (run.CheckedProducts < setup.Products.Count)
                {
                    setups.Add((setup, Math.Max(run.CheckedProducts, run.ClaimedProducts)));
                }
            }
        }

        var listIds = setups.Select(step => step.Setup.GameUrlId).Distinct().ToArray();
        var orders = await db.ProductListOrders.AsNoTracking()
            .Where(x => x.UserId == userId && listIds.Contains(x.GameUrlId))
            .ToDictionaryAsync(x => x.GameUrlId, cancellationToken);
        foreach (var (setup, cursor) in setups)
        {
            if (orders.TryGetValue(setup.GameUrlId, out var order) && order.Revision != setup.ProductOrderRevision)
            {
                ApplyPersonalOrder(setup, cursor, order.Revision, order.ProductIdsJson);
            }
        }

        var decisions = await db.ProductExclusions.Where(x => x.UserId == userId &&
            (x.RunId == 0 || (x.RunId == id && x.IsQueue == isQueue)))
            .Select(x => new { x.GameUrlId, x.ProductId, x.RunId }).ToListAsync(cancellationToken);
        var keys = decisions.Select(x => (x.GameUrlId, x.ProductId, x.RunId)).ToHashSet();
        return setups.SelectMany(step => step.Setup.Products.Skip(step.Cursor)
            .Concat(includeSkipped && step.Setup.SkippedIndexes is { } indexes
                ? indexes.Select(index => step.Setup.Products[index])
                    .Where(product => keys.Contains((step.Setup.GameUrlId, product.ProductId, id)))
                : [])
            .Select(product => new PendingProduct(step.Setup.GameUrlId, step.Setup.GameUrlName,
                product.ProductId, product.ProductName,
                keys.Contains((step.Setup.GameUrlId, product.ProductId, 0L)),
                keys.Contains((step.Setup.GameUrlId, product.ProductId, id)))))
            .DistinctBy(x => (x.GameUrlId, x.ProductId)).ToList();
    }

    public async Task<bool> RequeueAsync(
        string userId, long id, bool isQueue, long listId, long productId, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = db.Database.IsRelational()
                ? await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken)
                : null;
            var pending = await ReadPendingAsync(db, userId, id, isQueue, cancellationToken);
            var item = pending.Find(x => x.GameUrlId == listId && x.ProductId == productId);
            if (item is not { Skipped: true, Excluded: false })
            {
                return false;
            }

            var runs = db.ManualCheckRuns.Where(x => x.UserId == userId && x.GameUrlId == listId &&
                (x.Status == ManualCheckRunStatusEnum.Queued || x.Status == ManualCheckRunStatusEnum.Running ||
                 x.Status == ManualCheckRunStatusEnum.Paused || x.Status == ManualCheckRunStatusEnum.PauseRequested));
            var run = isQueue
                ? await runs.OrderBy(x => x.AutomaticQueueRunBlock!.SortOrder).FirstOrDefaultAsync(x => x.AutomaticQueueRunBlock != null &&
                    x.AutomaticQueueRunBlock.AutomaticQueueRunId == id &&
                    x.AutomaticQueueRunBlock.Status <= AutomaticQueueBlockRunStatusEnum.Paused, cancellationToken)
                : await runs.SingleOrDefaultAsync(x => x.Id == id && x.AutomaticQueueRunBlock == null, cancellationToken);

            if (run is not null)
            {
                var setup = DeserializeSetup(run.SetupJson);
                var upcoming = await ReadPendingAsync(db, userId, id, isQueue, cancellationToken, includeSkipped: false);
                var hasUpcomingSlot = upcoming.Any(x => x.GameUrlId == listId && x.ProductId == productId);
                if (!hasUpcomingSlot && run.CheckedProducts < setup.Products.Count && setup.SkippedIndexes is { } skipped)
                {
                    var previous = skipped.LastOrDefault(i => setup.Products[i].ProductId == productId, -1);
                    if (previous >= 0)
                    {
                        setup.Products.Add(setup.Products[previous]);
                        run.TotalProducts++;
                    }
                }
                run.SetupJson = JsonConvert.SerializeObject(setup, ContractJsonResolver.PersistenceSettings);
            }

            var decision = await db.ProductExclusions.SingleAsync(x => x.UserId == userId &&
                x.GameUrlId == listId && x.ProductId == productId && x.IsQueue == isQueue && x.RunId == id, cancellationToken);
            db.Remove(decision);
            await db.SaveChangesAsync(cancellationToken);
            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken);
            }
            return true;
        });
    }

    public async Task<bool> SkipAsync(
        string userId, long id, bool isQueue, long listId, long productId, bool persistent, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = db.Database.IsRelational()
            ? await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, cancellationToken)
            : null;
            var pending = await ReadPendingAsync(db, userId, id, isQueue, cancellationToken, includeSkipped: false);
            var item = pending.Find(x => x.GameUrlId == listId && x.ProductId == productId);
            if (item is null || item.Skipped && !persistent)
            {
                return false;
            }
            if (!item.Skipped)
            {
                db.ProductExclusions.Add(new ProductExclusion
                {
                    UserId = userId,
                    GameUrlId = listId,
                    ProductId = productId,
                    IsQueue = isQueue,
                    RunId = id
                });
            }
            if (persistent && !item.Excluded)
            {
                db.ProductExclusions.Add(new ProductExclusion
                {
                    UserId = userId,
                    GameUrlId = listId,
                    ProductId = productId
                });
            }
            await db.SaveChangesAsync(cancellationToken);
            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken);
            }
            return true;
        });
    }
}
