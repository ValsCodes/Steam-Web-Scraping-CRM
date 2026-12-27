using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using SteamApp.Contracts.GameUrlProduct;
using SteamApp.Domain.Entities;
using SteamApp.Infrastructure.Identity;
using SteamApp.Infrastructure.Persistence;
using SteamApp.IntegrationTests.Support;

namespace SteamApp.IntegrationTests.MinimalApis;

[TestFixture]
public sealed class GameUrlProductBulkIntegrationTests
{
    [Test]
    public async Task Favorites_SingleProductToggle_UsesTrackedWritesOnlyForChanges()
    {
        using var factory = new SteamAppFactory();
        var writes = new FavoriteWriteInterceptor();
        using var host = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
            services.AddDbContextFactory<ApplicationDbContext>(options => options.AddInterceptors(writes))));
        using var client = host.CreateClient(new Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri("https://localhost")
        });
        client.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", IntegrationJwt.CreateToken());
        await IntegrationSeed.SeedAsync(host.Services);

        foreach (var isFavorite in new[] { true, true, false, false })
        {
            var response = await client.PutAsJsonAsync("/api/my-favorites/1", new { productIds = new[] { 1 }, isFavorite });
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
        }
        Assert.That(writes.States, Is.EqualTo(new[] { EntityState.Added, EntityState.Deleted }));
    }

    private sealed class FavoriteWriteInterceptor : SaveChangesInterceptor
    {
        public List<EntityState> States { get; } = [];

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            States.AddRange(eventData.Context!.ChangeTracker.Entries<ProductFavorite>().Select(entry => entry.State));
            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    [Test]
    public async Task Favorites_RetryAndRemoveAcrossUrls_OnlyChangesAuthenticatedAccount()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        db.Users.Add(new ApplicationUser { Id = "other" });
        db.ProductFavorites.Add(new ProductFavorite { UserId = "other", ProductId = 1 });
        db.GameUrlsProducts.Add(new GameUrlProducts { ProductId = 1, GameUrlId = 2 });
        await db.SaveChangesAsync();
        var initial = await client.GetFromJsonAsync<GameUrlProductDto[]>("/api/game-url-products/1");
        Assert.That(initial!.Single().IsFavorite, Is.False);
        var stars = new { productIds = new long[] { 1, 1 }, isFavorite = true };
        (await client.PutAsJsonAsync("/api/my-favorites/1", stars)).EnsureSuccessStatusCode();
        (await client.PutAsJsonAsync("/api/my-favorites/1", stars)).EnsureSuccessStatusCode();
        var linked = await client.GetFromJsonAsync<GameUrlProductDto[]>("/api/game-url-products/2");
        Assert.That(linked!.Single().IsFavorite, Is.True);
        (await client.PutAsJsonAsync("/api/my-favorites/2",
            new { stars.productIds, isFavorite = false })).EnsureSuccessStatusCode();
        Assert.That(await db.ProductFavorites.Select(x => x.UserId).ToListAsync(), Is.EqualTo(new[] { "other" }));
    }

    [Test]
    public async Task Favorites_InvalidSelectionAndFailedBulkWrite_LeaveNoPartialFavorites()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var ids = Enumerable.Range(10, 510).Select(id => (long)id).ToArray();
        db.Products.AddRange(ids.Select(id => new Product { Id = id, GameId = 1, Name = $"P{id}", IsActive = true }));
        db.GameUrlsProducts.AddRange(ids.Select(id => new GameUrlProducts { GameUrlId = 1, ProductId = id }));
        db.Products.Add(new Product { Id = 520, GameId = 1, Name = "Inactive", IsActive = false });
        db.GameUrlsProducts.Add(new GameUrlProducts { GameUrlId = 1, ProductId = 520 });
        await db.SaveChangesAsync();
        const string url = "/api/my-favorites/1";
        foreach (var rejected in new[] { 2, 520, 999 })
        {
            var invalid = await client.PutAsJsonAsync(url, new { productIds = new[] { 1, rejected }, isFavorite = true });
            Assert.That(invalid.StatusCode, Is.EqualTo(HttpStatusCode.BadRequest));
        }
        Assert.That(await db.ProductFavorites.CountAsync(), Is.Zero);
        await db.Database.ExecuteSqlRawAsync(
            "CREATE TRIGGER reject_favorite BEFORE INSERT ON product_favorite " +
            "WHEN NEW.product_id = 519 BEGIN SELECT RAISE(ABORT, 'Forced bulk failure'); END;");
        var response = await client.PutAsJsonAsync(url, new { productIds = ids, isFavorite = true });
        Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.InternalServerError));
        Assert.That(await db.ProductFavorites.CountAsync(), Is.Zero);
        await db.Database.ExecuteSqlRawAsync("DROP TRIGGER reject_favorite");
        (await client.PutAsJsonAsync(url, new { productIds = ids, isFavorite = true })).EnsureSuccessStatusCode();
        Assert.That(await db.ProductFavorites.CountAsync(), Is.EqualTo(ids.Length));
    }

    [Test]
    public async Task BulkSync_LargeSelectionAndRetry_PersistsEveryRelationAndPreservesStock()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        var productIds = Enumerable.Range(10, 699).Select(id => (long)id).Prepend(1L).ToArray();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Products.AddRange(productIds.Skip(1).Select(id => new Product
            {
                Id = id,
                GameId = 1,
                Name = $"Product {id}",
                IsActive = true,
                UserId = null,
            }));
            (await db.GameUrlsProducts.FindAsync(1L, 1L))!.CurrentStock = 42;
            await db.SaveChangesAsync();
        }

        var first = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = productIds });
        var retry = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = productIds.Concat(new long[] { 1, 10 }).ToArray() });
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var relations = await verify.GameUrlsProducts.Where(x => x.GameUrlId == 1).ToListAsync();
        Assert.Multiple(() =>
        {
            Assert.That(first.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
            Assert.That(retry.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
            Assert.That(relations.Select(x => x.ProductId), Is.EquivalentTo(productIds));
            Assert.That(relations.Single(x => x.ProductId == 1).CurrentStock, Is.EqualTo(42));
        });
    }

    [Test]
    public async Task BulkSync_InsertFailureAfterDelete_RollsBackAllEarlierWrites()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Products.AddRange(
                new Product { Id = 10, GameId = 1, Name = "Ten", UserId = null },
                new Product { Id = 11, GameId = 1, Name = "Eleven", UserId = null });
            (await db.GameUrlsProducts.FindAsync(1L, 1L))!.CurrentStock = 42;
            await db.SaveChangesAsync();
            await db.Database.ExecuteSqlRawAsync(
                "CREATE TRIGGER reject_bulk_insert BEFORE INSERT ON game_url_products " +
                "WHEN NEW.product_id = 11 BEGIN SELECT RAISE(ABORT, 'Forced bulk failure'); END;");
        }

        var response = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = [10, 11] });
        var errorBody = await response.Content.ReadAsStringAsync();
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var relations = await verify.GameUrlsProducts.Where(x => x.GameUrlId == 1).ToListAsync();
        Assert.Multiple(() =>
        {
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.InternalServerError));
            Assert.That(errorBody, Does.Not.Contain("Forced bulk failure"));
            Assert.That(relations.Select(x => x.ProductId), Is.EqualTo(new long[] { 1 }));
            Assert.That(relations[0].CurrentStock, Is.EqualTo(42));
        });
    }

    [TestCase(null)]
    [TestCase(new long[] { 0 })]
    [TestCase(new long[] { -1 })]
    [TestCase(new long[] { 1, 404 })]
    [TestCase(new long[] { 1, 2 })]
    public async Task BulkSync_InvalidOrWrongGameIds_LeavesExistingSelectionUnchanged(long[]? productIds)
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();

        var response = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = productIds });
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.Multiple(() =>
        {
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.BadRequest));
            Assert.That(db.GameUrlsProducts.Where(x => x.GameUrlId == 1).Select(x => x.ProductId),
                Is.EqualTo(new long[] { 1 }));
        });
    }

    [Test]
    public async Task BulkSync_OversizedSelection_ReturnsBadRequestWithoutMutation()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();

        var response = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = Enumerable.Repeat(1L, 10_001).ToArray() });
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.Multiple(() =>
        {
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.BadRequest));
            Assert.That(db.GameUrlsProducts.Count(x => x.GameUrlId == 1), Is.EqualTo(1));
        });
    }

    [Test]
    public async Task BulkSync_EmptySelection_RemovesOnlyThatUrlsRelations()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.GameUrlsProducts.Add(new GameUrlProducts { ProductId = 1, GameUrlId = 2 });
            await db.SaveChangesAsync();
        }

        var response = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = [] });
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.Multiple(() =>
        {
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
            Assert.That(verify.GameUrlsProducts.Any(x => x.GameUrlId == 1), Is.False);
            Assert.That(verify.GameUrlsProducts.Any(x => x.GameUrlId == 2 && x.ProductId == 1), Is.True);
        });
    }

    [Test]
    public async Task BulkSync_AnonymousOrForeignIds_RejectsWithoutMutating()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        using var anonymous = factory.CreateAnonymousClient();
        using var wrongScope = factory.CreateAuthenticatedClient("unrelated-scope");
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Users.Add(new ApplicationUser { Id = "other-user", UserName = "other-user" });
            db.Products.Add(new Product { Id = 99, GameId = 1, Name = "Foreign", UserId = "other-user" });
            db.GameUrls.Add(new GameUrl { Id = 99, GameId = 1, Name = "Foreign", UserId = "other-user" });
            await db.SaveChangesAsync();
        }

        var unauthenticated = await anonymous.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = [] });
        var foreignProduct = await client.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = [1, 99] });
        var foreignUrl = await client.PutAsJsonAsync("/api/game-url-products/99/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = [1] });
        var forbidden = await wrongScope.PutAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkSyncDto { ProductIds = [] });
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.Multiple(() =>
        {
            Assert.That(unauthenticated.StatusCode, Is.EqualTo(HttpStatusCode.Unauthorized));
            Assert.That(foreignProduct.StatusCode, Is.EqualTo(HttpStatusCode.BadRequest));
            Assert.That(foreignUrl.StatusCode, Is.EqualTo(HttpStatusCode.NotFound));
            Assert.That(forbidden.StatusCode, Is.EqualTo(HttpStatusCode.Forbidden));
            Assert.That(verify.GameUrlsProducts.Where(x => x.GameUrlId == 1).Select(x => x.ProductId),
                Is.EqualTo(new long[] { 1 }));
        });
    }

    [Test]
    public async Task BulkUpdate_AddsAndRemovesOnlyRequestedRelations()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Products.AddRange(
                new Product { Id = 10, GameId = 1, Name = "Ten", IsActive = true, UserId = null },
                new Product { Id = 11, GameId = 1, Name = "Eleven", IsActive = true, UserId = null });
            db.GameUrlsProducts.Add(new GameUrlProducts { ProductId = 11, GameUrlId = 1, CurrentStock = 7 });
            (await db.GameUrlsProducts.FindAsync(1L, 1L))!.CurrentStock = 42;
            await db.SaveChangesAsync();
        }

        var response = await client.PatchAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkUpdateDto { AddProductIds = [10], RemoveProductIds = [1] });
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var relations = await verify.GameUrlsProducts.Where(x => x.GameUrlId == 1)
            .OrderBy(x => x.ProductId)
            .ToListAsync();
        Assert.Multiple(() =>
        {
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
            Assert.That(relations.Select(x => x.ProductId), Is.EqualTo(new long[] { 10, 11 }));
            Assert.That(relations.Single(x => x.ProductId == 10).CurrentStock, Is.Zero);
            Assert.That(relations.Single(x => x.ProductId == 11).CurrentStock, Is.EqualTo(7));
        });
    }

    [Test]
    public async Task BulkUpdate_DuplicatesAndRetry_AreIdempotent()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Products.Add(new Product
            {
                Id = 10,
                GameId = 1,
                Name = "Ten",
                IsActive = true,
                UserId = null,
            });
            await db.SaveChangesAsync();
        }

        var input = new GameUrlProductBulkUpdateDto
        {
            AddProductIds = [10, 10],
            RemoveProductIds = [1, 1],
        };
        var first = await client.PatchAsJsonAsync("/api/game-url-products/1/bulk", input);
        var retry = await client.PatchAsJsonAsync("/api/game-url-products/1/bulk", input);
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.Multiple(() =>
        {
            Assert.That(first.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
            Assert.That(retry.StatusCode, Is.EqualTo(HttpStatusCode.NoContent));
            Assert.That(verify.GameUrlsProducts.Where(x => x.GameUrlId == 1).Select(x => x.ProductId),
                Is.EqualTo(new long[] { 10 }));
        });
    }

    [Test]
    public async Task BulkUpdate_InsertFailureAfterDelete_RollsBackAllEarlierWrites()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Products.Add(new Product
            {
                Id = 11,
                GameId = 1,
                Name = "Eleven",
                IsActive = true,
                UserId = null,
            });
            (await db.GameUrlsProducts.FindAsync(1L, 1L))!.CurrentStock = 42;
            await db.SaveChangesAsync();
            await db.Database.ExecuteSqlRawAsync(
                "CREATE TRIGGER reject_bulk_update_insert BEFORE INSERT ON game_url_products " +
                "WHEN NEW.product_id = 11 BEGIN SELECT RAISE(ABORT, 'Forced bulk failure'); END;");
        }

        var response = await client.PatchAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkUpdateDto { AddProductIds = [11], RemoveProductIds = [1] });
        var errorBody = await response.Content.ReadAsStringAsync();
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        var relations = await verify.GameUrlsProducts.Where(x => x.GameUrlId == 1).ToListAsync();
        Assert.Multiple(() =>
        {
            Assert.That(response.StatusCode, Is.EqualTo(HttpStatusCode.InternalServerError));
            Assert.That(errorBody, Does.Not.Contain("Forced bulk failure"));
            Assert.That(relations.Select(x => x.ProductId), Is.EqualTo(new long[] { 1 }));
            Assert.That(relations[0].CurrentStock, Is.EqualTo(42));
        });
    }

    [Test]
    public async Task BulkUpdate_AnonymousOverlapOrForeignIds_RejectsWithoutMutating()
    {
        using var factory = new SteamAppFactory();
        using var client = factory.CreateAuthenticatedClient();
        using var anonymous = factory.CreateAnonymousClient();
        await factory.ResetDatabaseAsync();
        using (var scope = factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
            db.Users.Add(new ApplicationUser { Id = "other-user", UserName = "other-user" });
            db.Products.Add(new Product { Id = 99, GameId = 1, Name = "Foreign", UserId = "other-user" });
            await db.SaveChangesAsync();
        }

        var unauthenticated = await anonymous.PatchAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkUpdateDto { RemoveProductIds = [1] });
        var overlap = await client.PatchAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkUpdateDto { AddProductIds = [1], RemoveProductIds = [1] });
        var foreign = await client.PatchAsJsonAsync("/api/game-url-products/1/bulk",
            new GameUrlProductBulkUpdateDto { AddProductIds = [99] });
        using var verifyScope = factory.Services.CreateScope();
        var verify = verifyScope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        Assert.Multiple(() =>
        {
            Assert.That(unauthenticated.StatusCode, Is.EqualTo(HttpStatusCode.Unauthorized));
            Assert.That(overlap.StatusCode, Is.EqualTo(HttpStatusCode.BadRequest));
            Assert.That(foreign.StatusCode, Is.EqualTo(HttpStatusCode.BadRequest));
            Assert.That(verify.GameUrlsProducts.Where(x => x.GameUrlId == 1).Select(x => x.ProductId),
                Is.EqualTo(new long[] { 1 }));
        });
    }
}
