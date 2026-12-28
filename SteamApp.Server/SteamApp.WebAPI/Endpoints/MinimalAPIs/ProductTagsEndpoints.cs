using System.Data;
using EFCore.BulkExtensions;
using Microsoft.EntityFrameworkCore;
using SteamApp.Domain.Entities;
using SteamApp.Contracts.Common;
using SteamApp.Infrastructure.Persistence;
using SteamApp.WebAPI.Security;

namespace SteamApp.WebAPI.Endpoints.MinimalAPIs;

public static class ProductTagsEndpoints
{
    public static WebApplication MapProductTagsEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("api/product-tags")
                       .WithTags("ProductTags")
                       .RequireAuthorization(SecurityPolicies.ApiUser)
                       .RequireRateLimiting(SecurityPolicies.ApiRateLimit);

        group.MapPut("/bulk", UpdateTagsAsync)
            .RequireAuthorization(SecurityPolicies.AdminOnly)
            .RequireAuthorization(SecurityPolicies.UserSession);

        // GET: /api/product-tags
        group.MapGet("/", async (
            HttpContext httpContext,
            ApplicationDbContext db) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var items = await db.ProductTags
                .AsNoTracking()
                .Where(x => x.Product.UserId == null && x.Tag.UserId == null)
                .Select(x => new
                {
                    x.ProductId,
                    ProductName = x.Product.Name,
                    x.TagId,
                    TagName = x.Tag.Name
                })
                .ToListAsync();

            return Results.Ok(items);
        });

        // GET: /api/product-tags/{productId}/{tagId}
        group.MapGet("/{productId:long}/{tagId:long}", async (
            long productId,
            long tagId,
            HttpContext httpContext,
            ApplicationDbContext db) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var exists = await db.ProductTags
                .AsNoTracking()
                .AnyAsync(x =>
                    x.ProductId == productId &&
                    x.TagId == tagId &&
                    x.Product.UserId == null &&
                    x.Tag.UserId == null);

            return exists
                ? Results.Ok()
                : Results.NotFound();
        });

        // GET: /api/product-tags/product/{productId}
        group.MapGet("/product/{productId:long}", async (
            long productId,
            HttpContext httpContext,
            ApplicationDbContext db) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var tags = await db.ProductTags
                .AsNoTracking()
                .Where(x => x.ProductId == productId && x.Product.UserId == null && x.Tag.UserId == null)
                .Select(x => new
                {
                    x.TagId,
                    TagName = x.Tag.Name
                })
                .ToListAsync();

            return Results.Ok(tags);
        });

        // POST: /api/product-tags
        group.MapPost("/", async (
    ProductTagCreateDto input,
    HttpContext httpContext,
    ApplicationDbContext db) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var productExists = await db.Products
                .AnyAsync(p => p.Id == input.ProductId && p.UserId == null);

            var tagExists = await db.Tags
                .AnyAsync(t => t.Id == input.TagId && t.UserId == null);

            if (!productExists || !tagExists)
            {
                return Results.BadRequest("Invalid ProductId or TagId");
            }

            var exists = await db.ProductTags.AnyAsync(x =>
                x.ProductId == input.ProductId &&
                x.TagId == input.TagId &&
                x.Product.UserId == null &&
                x.Tag.UserId == null);

            if (exists)
            {
                return Results.Conflict("Relation already exists");
            }

            var entity = new ProductTags
            {
                ProductId = input.ProductId,
                TagId = input.TagId
            };

            db.ProductTags.Add(entity);
            await db.SaveChangesAsync();

            return Results.Created(
                $"/api/product-tags/{input.ProductId}/{input.TagId}",
                null);
        });

        // DELETE: /api/product-tags/{productId}/{tagId}
        group.MapDelete("/{productId:long}/{tagId:long}", async (
            long productId,
            long tagId,
            HttpContext httpContext,
            ApplicationDbContext db) =>
        {
            var userId = httpContext.User.GetUserId();
            if (userId is null) { return Results.Unauthorized(); }

            var entity = await db.ProductTags.FirstOrDefaultAsync(x =>
                x.ProductId == productId &&
                x.TagId == tagId &&
                x.Product.UserId == null &&
                x.Tag.UserId == null);

            if (entity is null)
            {
                return Results.NotFound();
            }

            db.ProductTags.Remove(entity);
            await db.SaveChangesAsync();

            return Results.NoContent();
        });

        return app;
    }

    private static async Task<IResult> UpdateTagsAsync(
        ProductTagBulkDto input, ApplicationDbContext db, CancellationToken ct)
    {
        if (input.GameId <= 0 || input.ProductIds is not { Length: > 0 and <= 10000 } ||
            input.TagIds is not { Length: > 0 and <= 100 } ||
            (long)input.ProductIds.Length * input.TagIds.Length > 100000)
        {
            return Results.Problem(statusCode: 400, title: "Select up to 10,000 products, 100 tags and 100,000 pairs.");
        }

        var products = input.ProductIds.Distinct().Order().ToArray();
        var tags = input.TagIds.Distinct().Order().ToArray();
        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var productCount = await db.Products.CountAsync(p =>
                p.UserId == null && p.GameId == input.GameId && products.Contains(p.Id), ct);
            var tagCount = await db.Tags.CountAsync(t =>
                t.UserId == null && t.GameId == input.GameId && tags.Contains(t.Id), ct);
            if (productCount != products.Length || tagCount != tags.Length)
            {
                return Results.Problem(statusCode: 400, title: "Select catalog products and tags from the same game.");
            }

            var existing = await db.ProductTags.AsNoTracking()
                .Where(x => products.Contains(x.ProductId) && tags.Contains(x.TagId))
                .ToListAsync(ct);
            if (input.Remove && existing.Count > 0)
            {
                await db.BulkDeleteAsync(existing, cancellationToken: ct);
            }
            else if (!input.Remove)
            {
                var assigned = existing.Select(x => (x.ProductId, x.TagId)).ToHashSet();
                var additions = (from productId in products
                                 from tagId in tags
                                 where !assigned.Contains((productId, tagId))
                                 select new ProductTags { ProductId = productId, TagId = tagId }).ToList();
                if (additions.Count > 0)
                {
                    await db.BulkInsertAsync(additions, new BulkConfig
                    {
                        SqlBulkCopyOptions = SqlBulkCopyOptions.CheckConstraints | SqlBulkCopyOptions.FireTriggers,
                    }, cancellationToken: ct);
                }
            }

            await transaction.CommitAsync(ct);
            return Results.NoContent();
        });
    }
}
