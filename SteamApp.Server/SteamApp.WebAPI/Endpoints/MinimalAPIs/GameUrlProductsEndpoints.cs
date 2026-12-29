using Wire = SteamApp.Contracts.Enums;
using System.Data;
using EFCore.BulkExtensions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using SteamApp.Application.Utilities;
using SteamApp.Domain.Entities;
using SteamApp.Domain.Enums;
using SteamApp.Infrastructure.Persistence;
using SteamApp.Contracts.GameUrlProduct;
using SteamApp.Contracts.Pagination;
using SteamApp.WebAPI.Security;

namespace SteamApp.WebAPI.Endpoints.MinimalAPIs;

public static class GameUrlProductsEndpoints
{
    public static IEnumerable<string> Tags { get; private set; } = [];

    public static WebApplication MapGameUrlProductsEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("api/game-url-products")
            .WithTags("GameUrlProducts")
            .RequireAuthorization(SecurityPolicies.ApiUser)
            .RequireRateLimiting(SecurityPolicies.ApiRateLimit);

        group.MapPut("{gameUrlId:long}/order", MoveProductAsync)
            .WithName("MovePersonalProduct")
            .RequireAuthorization(SecurityPolicies.UserSession);

        group.MapGet("/", async (HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var items = await ProjectProductsAsync(db, VisibleProducts(db, httpContext), userId, ct);
            return Results.Ok(items);
        }).RequireAuthorization(SecurityPolicies.UserSession);

        group.MapGet("/{productId:long}/{gameUrlId:long}", async (
            long productId, long gameUrlId, HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var exists = await VisibleProducts(db, httpContext).AnyAsync(x =>
                x.ProductId == productId && x.GameUrlId == gameUrlId, ct);
            return exists ? Results.Ok() : Results.NotFound();
        });

        group.MapGet("{gameUrlId:long}", async (
            long gameUrlId, HttpContext httpContext, ApplicationDbContext db,
            ILogger<Program> logger, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var started = System.Diagnostics.Stopwatch.GetTimestamp();
            var order = await ReadOrderAsync(db, userId, gameUrlId, ct);
            var orderTime = System.Diagnostics.Stopwatch.GetElapsedTime(started);
            var positions = order.Select((id, index) => (id, index)).ToDictionary(x => x.id, x => x.index);
            var orderReady = System.Diagnostics.Stopwatch.GetElapsedTime(started);
            var items = await ProjectProductsAsync(db, VisibleProducts(db, httpContext)
                .Where(x => x.GameUrlId == gameUrlId).OrderBy(x => x.ProductId), userId, ct, positions);
            var productsReady = System.Diagnostics.Stopwatch.GetElapsedTime(started);
            logger.LogInformation(
                "LoadProducts list {ListId}: order lookup {OrderMs:F1} ms, order map {MapMs:F1} ms, products and sorting {ProductsMs:F1} ms, {Count} rows, trace {TraceId}",
                gameUrlId, orderTime.TotalMilliseconds, (orderReady - orderTime).TotalMilliseconds,
                (productsReady - orderReady).TotalMilliseconds, items.Count, httpContext.TraceIdentifier);
            return Results.Ok(items);
        }).RequireAuthorization(SecurityPolicies.UserSession);

        app.MapPut("/api/my-ratings/{productId:long}", async (
            long productId, ProductVoteUpdateDto input, HttpContext httpContext,
            ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (string.IsNullOrWhiteSpace(userId))
            {
                return Results.Unauthorized();
            }
            if (input.Score is < 1 or > 10)
            {
                return Results.Problem(statusCode: 400, title: "Choose an integer score from 1 to 10.");
            }

            var strategy = db.Database.CreateExecutionStrategy();
            return await strategy.ExecuteAsync(() => SaveVoteAsync(productId, input.Score, userId, db, ct));
        })
        .WithTags("GameUrlProducts")
        .RequireAuthorization(SecurityPolicies.ApiUser, SecurityPolicies.UserSession)
        .RequireRateLimiting(SecurityPolicies.ApiRateLimit);

        app.MapPut("/api/my-favorites/{gameUrlId:long}", async (
            long gameUrlId, ProductFavoriteUpdateDto input, HttpContext httpContext,
            ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (string.IsNullOrWhiteSpace(userId))
            {
                return Results.Unauthorized();
            }
            if (input.ProductIds is not { Length: > 0 and <= 10000 } || input.ProductIds.Any(id => id <= 0))
            {
                return Results.Problem(statusCode: 400, title: "Choose between 1 and 10000 valid products.");
            }

            var strategy = db.Database.CreateExecutionStrategy();
            return await strategy.ExecuteAsync(() => UpdateFavoritesAsync(gameUrlId, input, userId, db, ct));
        })
        .WithTags("GameUrlProducts")
        .RequireAuthorization(SecurityPolicies.ApiUser)
        .RequireRateLimiting(SecurityPolicies.ApiRateLimit);

        group.MapPost("/", async (
            GameUrlProductCreateDto input, HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var productExists = await db.Products.AnyAsync(p => p.Id == input.ProductId && p.UserId == null, ct);
            var gameUrlExists = await db.GameUrls.AnyAsync(g => g.Id == input.GameUrlId && g.UserId == null, ct);
            if (!productExists || !gameUrlExists)
            {
                return Results.BadRequest("Invalid ProductId or GameUrlId");
            }

            var alreadyExists = await db.GameUrlsProducts.AnyAsync(x =>
                x.ProductId == input.ProductId && x.GameUrlId == input.GameUrlId &&
                x.Product.UserId == null && x.GameUrl.UserId == null, ct);
            if (alreadyExists)
            {
                return Results.Conflict("Relation already exists");
            }

            db.GameUrlsProducts.Add(new GameUrlProducts
            {
                ProductId = input.ProductId,
                GameUrlId = input.GameUrlId,
            });
            await db.SaveChangesAsync(ct);
            return Results.Created($"/api/game-url-products/{input.ProductId}/{input.GameUrlId}", null);
        });

        // The IDs are the complete desired selection, including relations that already exist.
        group.MapPut("/{gameUrlId:long}/bulk", async (
            long gameUrlId, GameUrlProductBulkSyncDto input, HttpContext httpContext,
            ApplicationDbContext db, ILoggerFactory loggerFactory, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }
            if (gameUrlId <= 0 || input.ProductIds is null || input.ProductIds.Length > 10_000 ||
                input.ProductIds.Any(id => id <= 0))
            {
                return Results.BadRequest("Provide valid ProductIds (at most 10000).");
            }

            var productIds = input.ProductIds.Distinct().Order().ToArray();
            var strategy = db.Database.CreateExecutionStrategy();
            try
            {
                return await strategy.ExecuteAsync(() => BulkSyncProductsAsync(gameUrlId, productIds, userId, db, ct));
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception)
            {
                loggerFactory.CreateLogger(nameof(GameUrlProductsEndpoints))
                    .LogError(exception, "Bulk product relation sync failed for Product List {GameUrlId}", gameUrlId);
                return Results.Problem("Could not save product relations.", statusCode: StatusCodes.Status500InternalServerError);
            }
        })
        .WithName("BulkSyncGameUrlProducts")
        .Produces(StatusCodes.Status204NoContent)
        .Produces(StatusCodes.Status400BadRequest)
        .Produces(StatusCodes.Status404NotFound);

        // Applies only the requested additions and removals, preserving every other relation.
        group.MapPatch("/{gameUrlId:long}/bulk", async (
            long gameUrlId, GameUrlProductBulkUpdateDto input, HttpContext httpContext,
            ApplicationDbContext db, ILoggerFactory loggerFactory, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var requestedAddIds = input.AddProductIds ?? [];
            var requestedRemoveIds = input.RemoveProductIds ?? [];
            if (gameUrlId <= 0 || requestedAddIds.Length + requestedRemoveIds.Length > 10_000 ||
                requestedAddIds.Any(id => id <= 0) || requestedRemoveIds.Any(id => id <= 0))
            {
                return Results.BadRequest("Provide valid product relation changes (at most 10000 IDs).");
            }

            var addProductIds = requestedAddIds.Distinct().Order().ToArray();
            var removeProductIds = requestedRemoveIds.Distinct().Order().ToArray();
            if (addProductIds.Length == 0 && removeProductIds.Length == 0)
            {
                return Results.BadRequest("Provide at least one product relation change.");
            }
            if (addProductIds.Intersect(removeProductIds).Any())
            {
                return Results.BadRequest("A product cannot be added and removed in the same request.");
            }

            var strategy = db.Database.CreateExecutionStrategy();
            try
            {
                return await strategy.ExecuteAsync(() => BulkUpdateProductsAsync(
                    gameUrlId, addProductIds, removeProductIds, userId, db, ct));
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception exception)
            {
                loggerFactory.CreateLogger(nameof(GameUrlProductsEndpoints))
                    .LogError(exception, "Bulk product relation update failed for Product List {GameUrlId}", gameUrlId);
                return Results.Problem("Could not update product relations.", statusCode: StatusCodes.Status500InternalServerError);
            }
        })
        .WithName("BulkUpdateGameUrlProducts")
        .Produces(StatusCodes.Status204NoContent)
        .Produces(StatusCodes.Status400BadRequest)
        .Produces(StatusCodes.Status404NotFound);

        var inventory = app.MapGroup("api/my-inventory")
            .WithTags("MyInventory")
            .RequireAuthorization(SecurityPolicies.UserSession)
            .RequireRateLimiting(SecurityPolicies.ApiRateLimit);

        inventory.MapPut("/{productId:long}/{gameUrlId:long}/current-stock", async (
            long productId, long gameUrlId, GameUrlProductCurrentStockUpdateDto input,
            HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            return await UpdateCurrentStockAsync((productId, gameUrlId, userId),
                GameUrlProductStockOperationEnum.Assigned, input.CurrentStock, db, ct);
        })
        .WithName("AssignGameUrlProductCurrentStock")
        .Produces<GameUrlProductCurrentStockDto>()
        .Produces(StatusCodes.Status404NotFound);

        inventory.MapPatch("/{productId:long}/{gameUrlId:long}/current-stock/increment", async (
            long productId, long gameUrlId, HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            return await UpdateCurrentStockAsync((productId, gameUrlId, userId),
                GameUrlProductStockOperationEnum.Incremented, null, db, ct);
        })
        .WithName("IncrementGameUrlProductCurrentStock")
        .Produces<GameUrlProductCurrentStockDto>()
        .Produces(StatusCodes.Status404NotFound);

        inventory.MapPatch("/{productId:long}/{gameUrlId:long}/current-stock/decrement", async (
            long productId, long gameUrlId, HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            return await UpdateCurrentStockAsync((productId, gameUrlId, userId),
                GameUrlProductStockOperationEnum.Decremented, null, db, ct);
        })
        .WithName("DecrementGameUrlProductCurrentStock")
        .Produces<GameUrlProductCurrentStockDto>()
        .Produces(StatusCodes.Status404NotFound);

        inventory.MapGet("/{productId:long}/{gameUrlId:long}/current-stock/history", async (
            long productId, long gameUrlId, HttpContext httpContext, ApplicationDbContext db,
            [AsParameters] GameUrlProductStockHistoryQuery request, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            if (!await ActiveRelations(db).AnyAsync(x => x.ProductId == productId && x.GameUrlId == gameUrlId, ct))
            {
                return Results.NotFound();
            }

            var query = db.InventoryChanges.AsNoTracking()
                .Where(x => x.UserId == userId && x.ProductId == productId && x.GameUrlId == gameUrlId)
                .OrderByDescending(x => x.Id);
            var totalCount = await query.CountAsync(ct);
            var pageSize = request.NormalizedPageSize;
            var totalPages = totalCount == 0 ? 0 : (int)Math.Ceiling(totalCount / (double)pageSize);
            var page = totalPages == 0 ? 1 : Math.Min(request.NormalizedPage, totalPages);
            var items = await query.Skip((page - 1) * pageSize).Take(pageSize)
                .Select(x => new GameUrlProductStockHistoryDto
                {
                    Id = x.Id,
                    ProductId = x.ProductId,
                    GameUrlId = x.GameUrlId,
                    PreviousStock = x.PreviousStock,
                    NewStock = x.NewStock,
                    Operation = (Wire.GameUrlProductStockOperationEnum)x.Operation,
                    CreatedAtUtc = x.CreatedAtUtc,
                })
                .ToListAsync(ct);

            return Results.Ok(new PagedResponse<GameUrlProductStockHistoryDto>
            {
                Items = items,
                PageNumber = page,
                PageSize = pageSize,
                TotalCount = totalCount,
                TotalPages = totalPages,
            });
        })
        .WithName("GetGameUrlProductCurrentStockHistory")
        .Produces<PagedResponse<GameUrlProductStockHistoryDto>>()
        .Produces(StatusCodes.Status404NotFound);

        group.MapDelete("/{productId:long}/{gameUrlId:long}", async (
            long productId, long gameUrlId, HttpContext httpContext, ApplicationDbContext db, CancellationToken ct) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var entity = await db.GameUrlsProducts.FirstOrDefaultAsync(x =>
                x.ProductId == productId && x.GameUrlId == gameUrlId &&
                x.Product.UserId == null && x.GameUrl.UserId == null, ct);
            if (entity is null)
            {
                return Results.NotFound();
            }

            db.GameUrlsProducts.Remove(entity);
            await db.SaveChangesAsync(ct);
            return Results.NoContent();
        });

        return app;
    }

    private static async Task<IResult> BulkSyncProductsAsync(
        long gameUrlId, long[] productIds, string userId, ApplicationDbContext db, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        try
        {
            var gameId = await db.GameUrls.AsNoTracking()
                .Where(url => url.Id == gameUrlId && url.UserId == null)
                .Select(url => (long?)url.GameId)
                .FirstOrDefaultAsync(ct);
            if (gameId is null) { return Results.NotFound(); }

            var validCount = await db.Products.AsNoTracking().CountAsync(product =>
                productIds.Contains(product.Id) && product.UserId == null && product.GameId == gameId.Value, ct);
            if (validCount != productIds.Length)
            {
                return Results.BadRequest("Every product must belong to you and to the Product List's game.");
            }

            var existing = await db.GameUrlsProducts.AsNoTracking()
                .Where(relation => relation.GameUrlId == gameUrlId)
                .ToListAsync(ct);
            var desiredIds = productIds.ToHashSet();
            var existingIds = existing.Select(relation => relation.ProductId).ToHashSet();
            var deletes = existing.Where(relation => !desiredIds.Contains(relation.ProductId)).ToList();
            var inserts = productIds.Where(id => !existingIds.Contains(id))
                .Select(id => new GameUrlProducts { GameUrlId = gameUrlId, ProductId = id })
                .ToList();

            if (deletes.Count > 0)
            {
                await db.BulkDeleteAsync(deletes, cancellationToken: ct);
            }
            if (inserts.Count > 0)
            {
                await db.BulkInsertAsync(inserts, new BulkConfig
                {
                    SqlBulkCopyOptions = SqlBulkCopyOptions.CheckConstraints | SqlBulkCopyOptions.FireTriggers,
                }, cancellationToken: ct);
            }
            await transaction.CommitAsync(ct);
            return Results.NoContent();
        }
        catch
        {
            await transaction.RollbackAsync(CancellationToken.None);
            throw;
        }
    }

    private static async Task<IResult> BulkUpdateProductsAsync(
        long gameUrlId,
        long[] addProductIds,
        long[] removeProductIds,
        string userId,
        ApplicationDbContext db,
        CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        try
        {
            var gameId = await db.GameUrls.AsNoTracking()
                .Where(url => url.Id == gameUrlId && url.UserId == null)
                .Select(url => (long?)url.GameId)
                .FirstOrDefaultAsync(ct);
            if (gameId is null) { return Results.NotFound(); }

            var productIds = addProductIds.Concat(removeProductIds).Distinct().ToArray();
            var validCount = await db.Products.AsNoTracking().CountAsync(product =>
                productIds.Contains(product.Id) && product.UserId == null && product.GameId == gameId.Value, ct);
            if (validCount != productIds.Length)
            {
                return Results.BadRequest("Every product must belong to you and to the Product List's game.");
            }

            var existing = await db.GameUrlsProducts.AsNoTracking()
                .Where(relation => relation.GameUrlId == gameUrlId && productIds.Contains(relation.ProductId))
                .ToListAsync(ct);
            var existingIds = existing.Select(relation => relation.ProductId).ToHashSet();
            var removeIds = removeProductIds.ToHashSet();
            var deletes = existing.Where(relation => removeIds.Contains(relation.ProductId)).ToList();
            var inserts = addProductIds.Where(id => !existingIds.Contains(id))
                .Select(id => new GameUrlProducts { GameUrlId = gameUrlId, ProductId = id })
                .ToList();

            if (deletes.Count > 0)
            {
                await db.BulkDeleteAsync(deletes, cancellationToken: ct);
            }
            if (inserts.Count > 0)
            {
                await db.BulkInsertAsync(inserts, new BulkConfig
                {
                    SqlBulkCopyOptions = SqlBulkCopyOptions.CheckConstraints | SqlBulkCopyOptions.FireTriggers,
                }, cancellationToken: ct);
            }

            await transaction.CommitAsync(ct);
            return Results.NoContent();
        }
        catch
        {
            await transaction.RollbackAsync(CancellationToken.None);
            throw;
        }
    }

    private static async Task<IResult> SaveVoteAsync(
        long productId, int score, string userId, ApplicationDbContext db, CancellationToken ct)
    {
        db.ChangeTracker.Clear();
        await using var transaction = db.Database.IsRelational()
            ? await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct)
            : null;
        if (!await ActiveRelations(db).AnyAsync(x => x.ProductId == productId, ct))
        {
            return Results.NotFound();
        }

        var vote = await db.ProductVotes.SingleOrDefaultAsync(x => x.ProductId == productId && x.UserId == userId, ct);
        if (vote is null)
        {
            vote = new ProductVote { ProductId = productId, UserId = userId };
            db.ProductVotes.Add(vote);
        }
        vote.Score = score;
        await db.SaveChangesAsync(ct);
        var summary = await db.ProductVotes.Where(x => x.ProductId == productId)
            .GroupBy(x => x.ProductId)
            .Select(group => new
            {
                CommunityAverage = group.Average(x => x.Score),
                VoteCount = group.Count(),
                MyScore = score
            })
            .SingleAsync(ct);
        if (transaction is not null)
        {
            await transaction.CommitAsync(ct);
        }
        return Results.Ok(summary);
    }

    private static async Task<IResult> UpdateFavoritesAsync(
        long gameUrlId, ProductFavoriteUpdateDto input, string userId, ApplicationDbContext db, CancellationToken ct)
    {
        var ids = input.ProductIds.Distinct().ToArray();
        db.ChangeTracker.Clear();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var valid = await db.GameUrlsProducts.CountAsync(x =>
            x.GameUrlId == gameUrlId && x.GameUrl.UserId == null && x.GameUrl.IsActive &&
            x.Product.UserId == null && x.Product.IsActive && x.Product.GameId == x.GameUrl.GameId &&
            x.Product.Game.UserId == null && ids.Contains(x.ProductId), ct);
        if (valid != ids.Length)
        {
            return Results.Problem(statusCode: 400, title: "Choose active products linked to this Product List.");
        }

        var existing = await db.ProductFavorites.AsNoTracking()
            .Where(x => x.UserId == userId && ids.Contains(x.ProductId))
            .ToListAsync(ct);
        if (input.IsFavorite)
        {
            var inserts = ids.Except(existing.Select(x => x.ProductId))
                .Select(id => new ProductFavorite { UserId = userId, ProductId = id }).ToList();
            if (inserts.Count == 1)
            {
                db.ProductFavorites.Add(inserts[0]);
                await db.SaveChangesAsync(ct);
            }
            else if (inserts.Count > 1)
            {
                await db.BulkInsertAsync(inserts, new BulkConfig
                {
                    SqlBulkCopyOptions = SqlBulkCopyOptions.CheckConstraints | SqlBulkCopyOptions.FireTriggers,
                }, cancellationToken: ct);
            }
        }
        else if (existing.Count == 1)
        {
            db.ProductFavorites.Remove(existing[0]);
            await db.SaveChangesAsync(ct);
        }
        else if (existing.Count > 1)
        {
            await db.BulkDeleteAsync(existing, cancellationToken: ct);
        }
        await transaction.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<long[]> ReadOrderAsync(ApplicationDbContext db, string userId, long gameUrlId, CancellationToken ct)
    {
        var json = await db.ProductListOrders.AsNoTracking()
            .Where(x => x.GameUrlId == gameUrlId && x.UserId == userId)
            .Select(x => x.ProductIdsJson).SingleOrDefaultAsync(ct);
        return json is null ? [] : System.Text.Json.JsonSerializer.Deserialize<long[]>(json) ?? [];
    }

    private static async Task<IResult> MoveProductAsync(
        long gameUrlId, MoveProductDto input, HttpContext context, ApplicationDbContext db, ILogger<Program> logger, CancellationToken ct)
    {
        var userId = context.User.GetUserId();
        if (userId is null)
        {
            return Results.Unauthorized();
        }
        if (input.PreviousOrder is not { Length: > 0 and <= 10000 } || input.Position < 1 ||
            input.Position > input.PreviousOrder.Length || !input.PreviousOrder.Contains(input.ProductId))
        {
            return Results.BadRequest();
        }

        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async attemptToken =>
        {
            db.ChangeTracker.Clear();
            await using var tx = db.Database.IsRelational()
                ? await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, attemptToken) : null;
            var saved = await db.ProductListOrders.SingleOrDefaultAsync(x =>
                x.UserId == userId && x.GameUrlId == gameUrlId, attemptToken);
            var active = await ActiveRelations(db).Where(x => x.GameUrlId == gameUrlId)
                .Select(x => x.ProductId).Order().ToListAsync(attemptToken);
            var remaining = active.ToHashSet();
            var ids = saved is null ? [] : System.Text.Json.JsonSerializer.Deserialize<List<long>>(saved.ProductIdsJson) ?? [];
            var ordered = ids.Where(remaining.Remove).Concat(active.Where(remaining.Contains)).ToList();
            if (!ordered.SequenceEqual(input.PreviousOrder))
            {
                logger.LogWarning("MoveProductAsync rejected stale order for list {ListId}, current count {Count}, submitted count {SubmittedCount}, trace {TraceId}",
                    gameUrlId, ordered.Count, input.PreviousOrder.Length, context.TraceIdentifier);
                return Results.Conflict();
            }

            ordered.Remove(input.ProductId);
            ordered.Insert(input.Position - 1, input.ProductId);
            if (saved is null)
            {
                saved = new ProductListOrder { UserId = userId, GameUrlId = gameUrlId, ProductIdsJson = "[]" };
                db.ProductListOrders.Add(saved);
            }
            saved.ProductIdsJson = System.Text.Json.JsonSerializer.Serialize(ordered);
            saved.Revision = Guid.NewGuid();
            await db.SaveChangesAsync(attemptToken);
            if (tx is not null)
            {
                await tx.CommitAsync(attemptToken);
            }
            return Results.NoContent();
        }, ct);
    }

    private static IQueryable<GameUrlProducts> VisibleProducts(ApplicationDbContext db, HttpContext context)
    {
        var admin = context.User.IsInRole(SecurityPolicies.AdminRole);
        if (!admin)
        {
            return ActiveRelations(db).AsNoTracking();
        }
        return db.GameUrlsProducts.AsNoTracking().Where(x =>
            x.Product.UserId == null && x.GameUrl.UserId == null && x.Product.Game.UserId == null);
    }

    private static async Task<IReadOnlyList<object>> ProjectProductsAsync(
        ApplicationDbContext db, IQueryable<GameUrlProducts> query, string userId, CancellationToken ct,
        Dictionary<long, int>? positions = null)
    {
        // Aggregate once per visible product, independently of the number of tags on its card.
        var productIds = query.Select(x => x.ProductId);
        var ratings = db.ProductVotes
            .Where(vote => productIds.Contains(vote.ProductId))
            .GroupBy(vote => vote.ProductId)
            .Select(group => new
            {
                ProductId = group.Key,
                Average = group.Average(vote => (double?)vote.Score),
                Count = group.Count(),
                Mine = group.Max(vote => vote.UserId == userId ? (int?)vote.Score : null)
            });

        var items = await query.AsSplitQuery()
            .LeftJoin(ratings, x => x.ProductId, rating => rating.ProductId, (x, rating) => new
            {
                x.ProductId,
                ProductName = x.Product.Name,
                x.GameUrlId,
                GameUrlName = x.GameUrl.Name,
                x.GameUrl.ScrapingModeId,
                ScrapingModeName = x.GameUrl.ScrapingMode != null ? x.GameUrl.ScrapingMode.Name : null,
                Tags = x.Product.ProductTags.Select(y => y.Tag.Name),
                FullUrl = x.Product.Name != null
                    ? x.GameUrl.PartialUrl + UrlUtilities.UrlEncode(x.Product.Name)
                    : x.GameUrl.PartialUrl,
                x.Product.IsActive,
                IsFavorite = x.Product.Favorites.Any(f => f.UserId == userId),
                CommunityAverage = rating!.Average,
                VoteCount = (int?)rating!.Count ?? 0,
                MyScore = rating!.Mine,
                CurrentStock = db.InventoryChanges
                    .Where(change => change.UserId == userId && change.ProductId == x.ProductId && change.GameUrlId == x.GameUrlId)
                    .OrderByDescending(change => change.Id)
                    .Select(change => change.NewStock)
                    .FirstOrDefault(),
            }).ToListAsync(ct);
        ct.ThrowIfCancellationRequested();
        return positions is null || positions.Count == 0
            ? items
            : items.OrderBy(x => positions.GetValueOrDefault(x.ProductId, int.MaxValue)).ToList();
    }

    private static async Task<IResult> UpdateCurrentStockAsync(
        (long ProductId, long GameUrlId, string UserId) key, GameUrlProductStockOperationEnum operation,
        int? assignedStock, ApplicationDbContext db, CancellationToken ct)
    {
        var (productId, gameUrlId, userId) = key;
        // Serializable range reads protect even the first adjustment when no history exists.
        var strategy = db.Database.CreateExecutionStrategy();
        long? savedHistoryId = null;
        return await strategy.ExecuteInTransactionAsync<ApplicationDbContext, IResult>(
            db,
            async (context, token) =>
            {
                context.ChangeTracker.Clear();
                savedHistoryId = null;
                if (!await ActiveRelations(context).AnyAsync(x => x.ProductId == productId && x.GameUrlId == gameUrlId, token))
                {
                    return Results.NotFound();
                }

                var currentStock = await context.InventoryChanges
                    .Where(x => x.UserId == userId && x.ProductId == productId && x.GameUrlId == gameUrlId)
                    .OrderByDescending(x => x.Id)
                    .Select(x => x.NewStock)
                    .FirstOrDefaultAsync(token);
                var nextStock = operation switch
                {
                    GameUrlProductStockOperationEnum.Assigned => assignedStock!.Value,
                    GameUrlProductStockOperationEnum.Incremented when currentStock < int.MaxValue => currentStock + 1,
                    GameUrlProductStockOperationEnum.Decremented when currentStock > int.MinValue => currentStock - 1,
                    _ => currentStock,
                };
                if (nextStock != currentStock)
                {
                    var history = new InventoryChange
                    {
                        ProductId = productId,
                        GameUrlId = gameUrlId,
                        PreviousStock = currentStock,
                        NewStock = nextStock,
                        Operation = operation,
                        CreatedAtUtc = DateTime.UtcNow,
                        UserId = userId,
                    };
                    context.InventoryChanges.Add(history);
                    await context.SaveChangesAsync(token);
                    savedHistoryId = history.Id;
                }

                return Results.Ok(new GameUrlProductCurrentStockDto { CurrentStock = nextStock });
            },
            (context, token) => savedHistoryId is long id
                ? context.InventoryChanges.AnyAsync(x => x.Id == id && x.UserId == userId, token)
                : Task.FromResult(false),
            IsolationLevel.Serializable,
            ct);
    }

    private static IQueryable<GameUrlProducts> ActiveRelations(ApplicationDbContext db)
    {
        return db.GameUrlsProducts.Where(x =>
            x.Product.UserId == null && x.Product.IsActive && x.GameUrl.UserId == null && x.GameUrl.IsActive &&
            x.Product.GameId == x.GameUrl.GameId && x.Product.Game.UserId == null && x.Product.Game.IsActive);
    }
}
