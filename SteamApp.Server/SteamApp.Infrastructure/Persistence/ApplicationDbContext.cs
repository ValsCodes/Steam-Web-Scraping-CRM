using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using SteamApp.Domain.Entities;
using SteamApp.Domain.Enums;
using SteamApp.Infrastructure.Identity;

namespace SteamApp.Infrastructure.Persistence;

public class ApplicationDbContext(DbContextOptions<ApplicationDbContext> options)
    : IdentityDbContext<ApplicationUser, IdentityRole, string>(options)
{
    public DbSet<ProductListOrder> ProductListOrders => Set<ProductListOrder>();
    public DbSet<ProductExclusion> ProductExclusions { get; set; }
    public DbSet<DailyFeatureCount> DailyFeatureCounts { get; set; }
    public DbSet<Game> Games { get; set; }
    public DbSet<GameUrl> GameUrls { get; set; }
    public DbSet<Product> Products { get; set; }
    public DbSet<ProductVote> ProductVotes { get; set; }
    public DbSet<ProductFavorite> ProductFavorites { get; set; }
    public DbSet<Pixel> Pixels { get; set; }
    public DbSet<WatchList> WatchList { get; set; }
    public DbSet<WishList> WishLists { get; set; }
    public DbSet<WishListCheckHistory> WishListCheckHistories { get; set; }
    public DbSet<GameUrlProducts> GameUrlsProducts { get; set; }
    public DbSet<GameUrlPixels> GameUrlsPixels { get; set; }
    public DbSet<GameAddOn> GameAddOns { get; set; }
    public DbSet<ScrapingMode> ScrapingModes { get; set; }
    public DbSet<Tag> Tags { get; set; }
    public DbSet<ItemGroup> ItemGroups { get; set; }
    public DbSet<ProductTags> ProductTags { get; set; }
    public DbSet<AutomatedScrapeHistory> AutomatedScrapeHistories { get; set; }
    public DbSet<ManualCheckListingPreference> ManualCheckListingPreferences { get; set; }
    public DbSet<ManualCheckCombination> ManualCheckCombinations { get; set; }
    public DbSet<ManualCheckPreset> ManualCheckPresets { get; set; }
    public DbSet<ManualCheckPresetGameUrl> ManualCheckPresetGameUrls { get; set; }
    public DbSet<ManualCheckCriterion> ManualCheckCriteria { get; set; }
    public DbSet<ManualCheckConditionOperator> ManualCheckConditionOperators { get; set; }
    public DbSet<ManualCheckRun> ManualCheckRuns { get; set; }
    public DbSet<AutomaticQueueDefinition> AutomaticQueueDefinitions { get; set; }
    public DbSet<AutomaticQueueBlock> AutomaticQueueBlocks { get; set; }
    public DbSet<AutomaticQueueRun> AutomaticQueueRuns { get; set; }
    public DbSet<AutomaticQueueRunBlock> AutomaticQueueRunBlocks { get; set; }
    public DbSet<AutomationPolicy> AutomationPolicies { get; set; }
    public DbSet<AutomationUsageInterval> AutomationUsageIntervals { get; set; }
    public DbSet<SessionPresenceLease> SessionPresenceLeases { get; set; }
    public DbSet<FeedbackRequest> FeedbackRequests { get; set; }
    public DbSet<FeedbackRequestHistory> FeedbackRequestHistories { get; set; }
    public DbSet<InventoryChange> InventoryChanges { get; set; }
    public DbSet<GameUrlProductStockHistory> GameUrlProductStockHistories { get; set; }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        modelBuilder.Entity<DailyFeatureCount>().HasKey(x => x.Day);
        modelBuilder.Entity<ProductListOrder>(entity =>
        {
            entity.HasKey(x => new { x.UserId, x.GameUrlId });
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne<GameUrl>().WithMany().HasForeignKey(x => x.GameUrlId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ProductExclusion>(entity =>
        {
            entity.HasKey(x => new { x.UserId, x.GameUrlId, x.ProductId, x.IsQueue, x.RunId });
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.ApplyConfigurationsFromAssembly(typeof(ApplicationDbContext).Assembly);

        modelBuilder.Entity<ApplicationUser>()
            .HasIndex(user => user.NormalizedEmail)
            .IsUnique()
            .HasFilter("[NormalizedEmail] IS NOT NULL");

        modelBuilder.Entity<Game>(ConfigureUserOwnedEntity);
        modelBuilder.Entity<GameUrl>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.HasOne(g => g.ScrapingMode)
                  .WithMany(s => s.GameUrls)
                  .HasForeignKey(g => g.ScrapingModeId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(g => g.ItemGroup)
                  .WithMany(g => g.GameUrls)
                  .HasForeignKey(g => g.ItemGroupId)
                  .OnDelete(DeleteBehavior.Restrict);
        });
        modelBuilder.Entity<WishList>(ConfigureUserOwnedEntity);
        modelBuilder.Entity<WishListCheckHistory>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.Property(x => x.GameName)
                  .HasMaxLength(WishListCheckHistory.GameNameMaxLength);

            entity.Property(x => x.CorrelationId)
                  .HasMaxLength(WishListCheckHistory.CorrelationIdMaxLength);

            entity.Property(x => x.ErrorCode)
                  .HasMaxLength(WishListCheckHistory.ErrorCodeMaxLength);

            entity.Property(x => x.ErrorText)
                  .HasMaxLength(WishListCheckHistory.ErrorTextMaxLength);

            entity.HasOne(x => x.WishList)
                  .WithMany()
                  .HasForeignKey(x => x.WishListId)
                  .OnDelete(DeleteBehavior.Cascade);

            entity.HasIndex(x => new { x.UserId, x.WishListId, x.StartedAtUtc });
        });
        modelBuilder.Entity<FeedbackRequest>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.Property(x => x.Type)
                  .HasColumnName("type");

            entity.Property(x => x.Title)
                  .HasMaxLength(FeedbackRequest.TitleMaxLength)
                  .HasColumnName("title");

            entity.Property(x => x.Description)
                  .HasMaxLength(FeedbackRequest.DescriptionMaxLength)
                  .HasColumnName("description");

            entity.Property(x => x.Area)
                  .HasMaxLength(FeedbackRequest.AreaMaxLength)
                  .HasColumnName("area");

            entity.Property(x => x.TargetResourceType)
                  .HasMaxLength(FeedbackRequest.TargetResourceTypeMaxLength)
                  .HasColumnName("target_resource_type");

            entity.Property(x => x.TargetResourceId)
                  .HasColumnName("target_resource_id");

            entity.Property(x => x.Status)
                  .HasColumnName("status");

            entity.Property(x => x.CreatedAtUtc)
                  .HasColumnName("created_at_utc");

            entity.Property(x => x.UpdatedAtUtc)
                  .HasColumnName("updated_at_utc");

            entity.Property(x => x.StatusChangedAtUtc)
                  .HasColumnName("status_changed_at_utc");

            entity.HasIndex(x => new { x.UserId, x.Status });
            entity.HasIndex(x => new { x.UserId, x.CreatedAtUtc });
        });
        modelBuilder.Entity<FeedbackRequestHistory>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.Property(x => x.Action)
                  .HasColumnName("action");

            entity.Property(x => x.CreatedAtUtc)
                  .HasColumnName("created_at_utc");

            entity.Property(x => x.PreviousType)
                  .HasColumnName("previous_type");

            entity.Property(x => x.NewType)
                  .HasColumnName("new_type");

            entity.Property(x => x.PreviousTitle)
                  .HasMaxLength(FeedbackRequest.TitleMaxLength)
                  .HasColumnName("previous_title");

            entity.Property(x => x.NewTitle)
                  .HasMaxLength(FeedbackRequest.TitleMaxLength)
                  .HasColumnName("new_title");

            entity.Property(x => x.PreviousDescription)
                  .HasMaxLength(FeedbackRequest.DescriptionMaxLength)
                  .HasColumnName("previous_description");

            entity.Property(x => x.NewDescription)
                  .HasMaxLength(FeedbackRequest.DescriptionMaxLength)
                  .HasColumnName("new_description");

            entity.Property(x => x.PreviousArea)
                  .HasMaxLength(FeedbackRequest.AreaMaxLength)
                  .HasColumnName("previous_area");

            entity.Property(x => x.NewArea)
                  .HasMaxLength(FeedbackRequest.AreaMaxLength)
                  .HasColumnName("new_area");

            entity.Property(x => x.PreviousStatus)
                  .HasColumnName("previous_status");

            entity.Property(x => x.NewStatus)
                  .HasColumnName("new_status");

            entity.HasOne(x => x.FeedbackRequest)
                  .WithMany()
                  .HasForeignKey(x => x.FeedbackRequestId)
                  .OnDelete(DeleteBehavior.Cascade);

            entity.HasIndex(x => new { x.UserId, x.FeedbackRequestId, x.CreatedAtUtc });
        });
        modelBuilder.Entity<GameAddOn>();
        modelBuilder.Entity<ScrapingMode>();
        modelBuilder.Entity<AutomatedScrapeHistory>(entity =>
        {
            entity.Property(x => x.UserId)
                  .HasMaxLength(450)
                  .HasColumnName("user_id");

            entity.Property(x => x.Endpoint)
                  .HasMaxLength(100)
                  .HasColumnName("endpoint");

            entity.Property(x => x.ScrapeType)
                  .HasMaxLength(50)
                  .HasColumnName("scrape_type");

            entity.Property(x => x.SetupJson)
                  .HasColumnName("setup_json");

            entity.Property(x => x.ResultsJson)
                  .HasColumnName("results_json");

            entity.Property(x => x.ErrorText)
                  .HasColumnName("error_text");

            entity.Property(x => x.Status)
                  .HasColumnName("status");

            entity.Property(x => x.StartedAtUtc)
                  .HasColumnName("started_at_utc");

            entity.Property(x => x.CompletedAtUtc)
                  .HasColumnName("completed_at_utc");

            entity.Property(x => x.CorrelationId)
                  .HasMaxLength(64)
                  .HasColumnName("correlation_id");

            entity.HasIndex(x => new { x.UserId, x.Date });
            entity.HasIndex(x => new { x.UserId, x.Status });
            entity.HasIndex(x => x.GameUrlId);
        });
        modelBuilder.Entity<ManualCheckListingPreference>(entity =>
        {
            entity.ToTable("manual_check_listing_preference");
            entity.HasKey(x => new { x.UserId, x.PresetId });
            entity.Property(x => x.UserId).HasColumnName("user_id").HasMaxLength(450);
            entity.Property(x => x.PresetId).HasColumnName("preset_id");
            entity.Property(x => x.ListingLimit).HasColumnName("listing_limit");
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne<ManualCheckPreset>().WithMany().HasForeignKey(x => x.PresetId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ManualCheckCombination>(entity =>
        {
            entity.ToTable("manual_check_combination");
            entity.Property(x => x.ListingLimit).HasColumnName("listing_limit");
            entity.Property(x => x.Id).HasColumnName("id");
            entity.Property(x => x.UserId).HasColumnName("user_id").HasMaxLength(450);
            entity.Property(x => x.GameId).HasColumnName("game_id");
            entity.Property(x => x.Name).HasColumnName("name").HasMaxLength(80);
            entity.Property(x => x.TermsJson).HasColumnName("terms_json");
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne<Game>().WithMany().HasForeignKey(x => x.GameId).OnDelete(DeleteBehavior.Cascade);
            entity.HasIndex(x => new { x.UserId, x.GameId });
            entity.HasIndex(x => x.GameId);
        });

        modelBuilder.Entity<ManualCheckPreset>(entity =>
        {
            entity.Property(x => x.UserId)
                  .HasMaxLength(450)
                  .HasColumnName("user_id");
            entity.Property(x => x.Name)
                  .HasMaxLength(ManualCheckPreset.NameMaxLength)
                  .HasColumnName("name");

            entity.Property(x => x.ListingLimit)
                  .HasDefaultValue(ManualCheckPreset.DefaultListingLimit)
                  .HasColumnName("listing_limit");

            entity.Property(x => x.CooldownMinutes)
                  .HasColumnName("cooldown_minutes");

            entity.Property(x => x.CooldownSeconds)
                  .HasColumnName("cooldown_seconds");

            entity.HasOne(x => x.Game)
                  .WithMany()
                  .HasForeignKey(x => x.GameId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(x => x.ItemGroup)
                  .WithMany(x => x.ManualCheckPresets)
                  .HasForeignKey(x => x.ItemGroupId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasIndex(x => new { x.UserId, x.GameId, x.Name })
                  .IsUnique();
            entity.HasIndex(x => new { x.GameId, x.Name })
                  .HasDatabaseName("IX_manual_check_preset_global_game_id_name")
                  .IsUnique()
                  .HasFilter("[user_id] IS NULL");
            entity.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<ManualCheckCriterion>(entity =>
        {
            entity.ToTable("manual_check_criterion", table =>
            {
                table.HasCheckConstraint(
                    "CK_manual_check_criterion_open_group_count",
                    "[open_group_count] >= 0 AND [open_group_count] <= 25");
                table.HasCheckConstraint(
                    "CK_manual_check_criterion_close_group_count",
                    "[close_group_count] >= 0 AND [close_group_count] <= 25");
            });

            entity.Property(x => x.NameContains)
                  .HasMaxLength(ManualCheckCriterion.TermMaxLength)
                  .HasColumnName("name_contains");

            entity.Property(x => x.ValueContains)
                  .HasMaxLength(ManualCheckCriterion.TermMaxLength)
                  .HasColumnName("value_contains");

            entity.Property(x => x.OpenGroupCount)
                  .HasDefaultValue(0)
                  .HasColumnName("open_group_count");

            entity.Property(x => x.CloseGroupCount)
                  .HasDefaultValue(0)
                  .HasColumnName("close_group_count");

            entity.HasOne(x => x.ManualCheckPreset)
                  .WithMany(x => x.Criteria)
                  .HasForeignKey(x => x.ManualCheckPresetId)
                  .OnDelete(DeleteBehavior.Cascade);

            entity.HasOne(x => x.ConditionOperator)
                  .WithMany(x => x.Criteria)
                  .HasForeignKey(x => x.ConditionOperatorId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasIndex(x => new { x.ManualCheckPresetId, x.SortOrder })
                  .IsUnique();
        });
        modelBuilder.Entity<ManualCheckConditionOperator>(entity =>
        {
            entity.Property(x => x.Name)
                  .HasMaxLength(ManualCheckConditionOperator.NameMaxLength)
                  .HasColumnName("name");

            entity.HasData(
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.And, Name = "AND" },
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.Or, Name = "OR" },
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.AndNot, Name = "AND NOT" },
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.OrNot, Name = "OR NOT" },
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.Xor, Name = "XOR" },
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.Nand, Name = "NAND" },
                new ManualCheckConditionOperator { Id = (long)ManualCheckConditionOperatorEnum.Nor, Name = "NOR" });
        });
        modelBuilder.Entity<ManualCheckRun>(entity =>
        {
            entity.Property(x => x.UserId)
                  .HasMaxLength(450)
                  .HasColumnName("user_id")
                  .IsRequired();
            entity.Property(x => x.PresetName)
                  .HasMaxLength(ManualCheckPreset.NameMaxLength)
                  .HasColumnName("preset_name");

            entity.Property(x => x.SetupJson)
                  .HasColumnName("setup_json");

            entity.Property(x => x.ResultsJson)
                  .HasColumnName("results_json");

            entity.Property(x => x.Status)
                  .HasColumnName("status")
                  .IsConcurrencyToken();

            entity.Property(x => x.PauseReason)
                  .HasColumnName("pause_reason");

            entity.Property(x => x.ErrorText)
                  .HasColumnName("error_text");

            entity.Property(x => x.CorrelationId)
                  .HasMaxLength(64)
                  .HasColumnName("correlation_id");

            entity.HasOne(x => x.ManualCheckPreset)
                  .WithMany(x => x.Runs)
                  .HasForeignKey(x => x.ManualCheckPresetId)
                  .OnDelete(DeleteBehavior.SetNull);

            entity.HasOne(x => x.Game)
                  .WithMany()
                  .HasForeignKey(x => x.GameId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(x => x.GameUrl)
                  .WithMany()
                  .HasForeignKey(x => x.GameUrlId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasIndex(x => x.Date);
            entity.HasIndex(x => x.Status);
            entity.HasIndex(x => x.GameId);
            entity.HasIndex(x => x.GameUrlId);
            entity.HasIndex(x => new { x.UserId, x.Date });
            entity.HasIndex(x => new { x.UserId, x.Status });
        });
        modelBuilder.Entity<ManualCheckPresetGameUrl>(entity =>
        {
            entity.HasKey(x => new { x.ManualCheckPresetId, x.GameUrlId });

            entity.HasOne(x => x.ManualCheckPreset)
                  .WithMany(x => x.GameUrls)
                  .HasForeignKey(x => x.ManualCheckPresetId)
                  .OnDelete(DeleteBehavior.Cascade);

            entity.HasOne(x => x.GameUrl)
                  .WithMany(x => x.ManualCheckPresets)
                  .HasForeignKey(x => x.GameUrlId)
                  .OnDelete(DeleteBehavior.Cascade);
        });
        modelBuilder.Entity<AutomaticQueueDefinition>(entity =>
        {
            entity.HasIndex(x => new { x.UserId, x.Name }).IsUnique();
            entity.HasIndex(x => x.Name)
                  .HasDatabaseName("IX_automatic_queue_definition_global_name")
                  .IsUnique()
                  .HasFilter("[user_id] IS NULL");
            entity.HasIndex(x => x.UserId);
        });
        modelBuilder.Entity<AutomaticQueueBlock>(entity =>
        {
            entity.HasOne(x => x.AutomaticQueueDefinition)
                  .WithMany(x => x.Blocks)
                  .HasForeignKey(x => x.AutomaticQueueDefinitionId)
                  .OnDelete(DeleteBehavior.Cascade);

            entity.HasIndex(x => new { x.AutomaticQueueDefinitionId, x.SortOrder }).IsUnique();
            entity.HasIndex(x => new { x.AutomaticQueueDefinitionId, x.BlockKey }).IsUnique();
        });
        modelBuilder.Entity<AutomaticQueueRun>(entity =>
        {
            entity.Property(x => x.Status).IsConcurrencyToken();

            entity.HasOne(x => x.AutomaticQueueDefinition)
                  .WithMany(x => x.Runs)
                  .HasForeignKey(x => x.AutomaticQueueDefinitionId)
                  .OnDelete(DeleteBehavior.SetNull);

            entity.HasIndex(x => new { x.UserId, x.Date });
            entity.HasIndex(x => x.Status);
            entity.HasIndex(x => x.AutomaticQueueDefinitionId)
                  .IsUnique()
                  .HasFilter("[automatic_queue_definition_id] IS NOT NULL AND [status] IN (1, 2, 3, 4)");
        });
        modelBuilder.Entity<AutomationPolicy>(entity =>
        {
            entity.ToTable("automation_policy", table =>
            {
                table.HasCheckConstraint(
                    "CK_automation_policy_singleton",
                    "[id] = 1");
                table.HasCheckConstraint(
                    "CK_automation_policy_limit",
                    "[non_admin_limit_seconds] >= 0 AND [non_admin_limit_seconds] <= 86400");
            });
            var rowVersion = entity.Property(x => x.RowVersion);
            if (Database.ProviderName == "Microsoft.EntityFrameworkCore.SqlServer")
            {
                rowVersion.IsRowVersion();
            }
            else
            {
                rowVersion.IsConcurrencyToken().ValueGeneratedNever();
            }
            entity.HasData(new AutomationPolicy
            {
                Id = AutomationPolicy.SingletonId,
                NonAdminLimitSeconds = AutomationPolicy.DefaultNonAdminLimitSeconds,
                LastModifiedAtUtc = new DateTime(2026, 10, 7, 0, 0, 0, DateTimeKind.Utc)
            });
        });
        modelBuilder.Entity<AutomationUsageInterval>(entity =>
        {
            entity.HasOne(x => x.ManualCheckRun)
                  .WithMany(x => x.UsageIntervals)
                  .HasForeignKey(x => x.ManualCheckRunId)
                  .OnDelete(DeleteBehavior.Cascade);
            entity.HasIndex(x => new { x.UserId, x.StartedAtUtc });
            entity.HasIndex(x => new { x.UserId, x.EndedAtUtc });
            entity.HasIndex(x => x.ManualCheckRunId)
                  .IsUnique()
                  .HasFilter("[ended_at_utc] IS NULL");
        });
        modelBuilder.Entity<SessionPresenceLease>(entity =>
        {
            entity.HasKey(x => x.TabId);
            entity.HasIndex(x => new { x.UserId, x.ExpiresAtUtc });
            entity.HasIndex(x => x.ExpiresAtUtc);
        });
        modelBuilder.Entity<AutomaticQueueRunBlock>(entity =>
        {
            entity.Property(x => x.Status).IsConcurrencyToken();

            entity.HasOne(x => x.AutomaticQueueRun)
                  .WithMany(x => x.Blocks)
                  .HasForeignKey(x => x.AutomaticQueueRunId)
                  .OnDelete(DeleteBehavior.Cascade);

            entity.HasOne(x => x.ManualCheckRun)
                  .WithOne(x => x.AutomaticQueueRunBlock)
                  .HasForeignKey<AutomaticQueueRunBlock>(x => x.ManualCheckRunId)
                  .OnDelete(DeleteBehavior.SetNull);

            entity.HasIndex(x => new { x.AutomaticQueueRunId, x.SortOrder }).IsUnique();
            entity.HasIndex(x => new { x.AutomaticQueueRunId, x.BlockKey }).IsUnique();
        });
        modelBuilder.Entity<WatchList>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.HasOne(w => w.GameUrl)
                  .WithMany(g => g.WatchLists)
                  .HasForeignKey(w => w.GameUrlId);

            entity.HasOne(w => w.Product)
                  .WithMany(p => p.WatchLists)
                  .HasForeignKey(w => w.ProductId);
        });

        modelBuilder.Entity<ScrapingMode>().HasData(
            new ScrapingMode { Id = (long)ScrapingModeEnum.ManualBatch, Name = "Manual Batch" },
            new ScrapingMode { Id = (long)ScrapingModeEnum.Batch, Name = "Batch" },
            new ScrapingMode { Id = (long)ScrapingModeEnum.PixelBatch, Name = "Pixel Batch" },
            new ScrapingMode { Id = (long)ScrapingModeEnum.PublicApi, Name = "Public API" });

        modelBuilder.Entity<Pixel>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.HasOne(p => p.Game)
                  .WithMany(g => g.Pixels)
                  .HasForeignKey(p => p.GameId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<Product>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.HasOne(p => p.Game)
                  .WithMany(g => g.Products)
                  .HasForeignKey(p => p.GameId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<GameAddOn>(entity =>
        {
            entity.HasOne(a => a.Game)
                  .WithMany(g => g.GameAddOns)
                  .HasForeignKey(a => a.GameId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<GameUrlPixels>(entity =>
        {
            entity.HasKey(e => new { e.PixelId, e.GameUrlId });

            entity.HasOne(e => e.Pixel)
                  .WithMany(p => p.GameUrlsPixels)
                  .HasForeignKey(e => e.PixelId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(e => e.GameUrl)
                  .WithMany(g => g.GameUrlsPixels)
                  .HasForeignKey(e => e.GameUrlId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ProductFavorite>(entity =>
        {
            entity.ToTable("product_favorite");
            entity.HasKey(x => new { x.UserId, x.ProductId });
            entity.Property(x => x.UserId).HasColumnName("user_id").HasMaxLength(450);
            entity.Property(x => x.ProductId).HasColumnName("product_id");
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne<Product>().WithMany(x => x.Favorites).HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<ProductVote>(entity =>
        {
            entity.ToTable("product_vote", table => table.HasCheckConstraint("CK_product_vote_score", "[score] BETWEEN 1 AND 10"));
            entity.HasKey(x => new { x.UserId, x.ProductId });
            entity.Property(x => x.UserId).HasColumnName("user_id").HasMaxLength(450);
            entity.Property(x => x.ProductId).HasColumnName("product_id");
            entity.Property(x => x.Score).HasColumnName("score");
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Cascade);
            entity.HasOne<Product>().WithMany(x => x.Votes).HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Cascade);
        });

        modelBuilder.Entity<GameUrlProducts>(entity =>
        {
            entity.HasKey(e => new { e.ProductId, e.GameUrlId });

            entity.Property(e => e.CurrentStock)
                  .HasDefaultValue(0);

            entity.HasOne(e => e.Product)
                  .WithMany(p => p.GameUrlsProducts)
                  .HasForeignKey(e => e.ProductId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(e => e.GameUrl)
                  .WithMany(g => g.GameUrlsProducts)
                  .HasForeignKey(e => e.GameUrlId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<ProductTags>(entity =>
        {
            entity.HasKey(e => new { e.ProductId, e.TagId });

            entity.HasOne(e => e.Product)
                  .WithMany(p => p.ProductTags)
                  .HasForeignKey(e => e.ProductId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(e => e.Tag)
                  .WithMany(g => g.ProductTags)
                  .HasForeignKey(e => e.TagId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<Tag>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.HasOne(p => p.Game)
                  .WithMany(g => g.Tags)
                  .HasForeignKey(p => p.GameId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasOne(t => t.ItemGroup)
                  .WithMany(t => t.Tags)
                  .HasForeignKey(t => t.ItemGroupId)
                  .OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<GameUrlProductStockHistory>(entity =>
        {
            entity.HasIndex(e => new { e.UserId, e.ProductId, e.GameUrlId, e.CreatedAtUtc });
        });

        modelBuilder.Entity<ItemGroup>(entity =>
        {
            ConfigureUserOwnedEntity(entity);

            entity.Property(t => t.Name)
                  .HasMaxLength(ItemGroup.NameMaxLength)
                  .IsRequired();

            entity.HasOne(t => t.Game)
                  .WithMany(g => g.ItemGroups)
                  .HasForeignKey(t => t.GameId)
                  .OnDelete(DeleteBehavior.Restrict);

            entity.HasIndex(t => new { t.UserId, t.GameId, t.Name })
                  .IsUnique();
        });
    }

    private static void ConfigureUserOwnedEntity<TEntity>(EntityTypeBuilder<TEntity> entity)
        where TEntity : class
    {
        entity.Property<string?>("UserId")
              .HasMaxLength(450)
              .HasColumnName("user_id");

        entity.HasIndex("UserId");

        entity.HasOne<ApplicationUser>()
              .WithMany()
              .HasForeignKey("UserId")
              .OnDelete(DeleteBehavior.SetNull);
    }
}
