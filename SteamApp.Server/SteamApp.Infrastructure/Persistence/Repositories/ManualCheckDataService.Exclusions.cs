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

    public async Task<bool> ClaimAndSkipAsync(long runId, int index, long productId, CancellationToken cancellationToken)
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
        var overrideSaved = DeserializeSetup(run.SetupJson).CheckOnceIds?.Contains(productId) == true;
        var skip = await db.ProductExclusions.AnyAsync(x => x.UserId == run.UserId &&
            x.GameUrlId == run.GameUrlId && x.ProductId == productId &&
            ((x.RunId == 0 && !overrideSaved) || (x.IsQueue == queueId.HasValue && x.RunId == scopeId)), cancellationToken);
        run.ClaimedProducts = index + 1;
        if (skip)
        {
            run.SkippedProducts++;
            run.CheckedProducts = index + 1;
        }
        await db.SaveChangesAsync(cancellationToken);
        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }
            return skip;
        });
    }

    public async Task<List<PendingProduct>> PendingAsync(string userId, long id, bool isQueue, CancellationToken cancellationToken)
    {
        await using var db = dbContextFactory.CreateDbContext();
        return await ReadPendingAsync(db, userId, id, isQueue, cancellationToken);
    }

    private static async Task<List<PendingProduct>> ReadPendingAsync(
        ApplicationDbContext db, string userId, long id, bool isQueue, CancellationToken cancellationToken)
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
                setups.Add((DeserializeSetup(run.SetupJson), Math.Max(run.CheckedProducts, run.ClaimedProducts)));
            }
        }

        var decisions = await db.ProductExclusions.Where(x => x.UserId == userId &&
            (x.RunId == 0 || (x.RunId == id && x.IsQueue == isQueue)))
            .Select(x => new { x.GameUrlId, x.ProductId, x.RunId }).ToListAsync(cancellationToken);
        var keys = decisions.Select(x => (x.GameUrlId, x.ProductId, x.RunId)).ToHashSet();
        return setups.SelectMany(step => step.Setup.Products.Skip(step.Cursor)
            .Select(product => new PendingProduct(step.Setup.GameUrlId, step.Setup.GameUrlName,
                product.ProductId, product.ProductName,
                keys.Contains((step.Setup.GameUrlId, product.ProductId, 0L)),
                keys.Contains((step.Setup.GameUrlId, product.ProductId, id)))))
            .DistinctBy(x => (x.GameUrlId, x.ProductId)).ToList();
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
        var pending = await ReadPendingAsync(db, userId, id, isQueue, cancellationToken);
        var item = pending.Find(x => x.GameUrlId == listId && x.ProductId == productId);
        if (item is null)
        {
            return false;
        }
        if (!item.Skipped)
        {
            db.ProductExclusions.Add(new ProductExclusion
            {
                UserId = userId, GameUrlId = listId, ProductId = productId, IsQueue = isQueue, RunId = id
            });
        }
        if (persistent && !item.Excluded)
        {
            db.ProductExclusions.Add(new ProductExclusion
            {
                UserId = userId, GameUrlId = listId, ProductId = productId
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
