using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace SteamApp.Infrastructure.Persistence.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20261229120000_ManualPresetAvailability")]
public sealed class ManualPresetAvailability : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "manual_check_listing_preference",
            columns: table => new
            {
                user_id = table.Column<string>(type: "nvarchar(450)", nullable: false),
                preset_id = table.Column<long>(type: "bigint", nullable: false),
                listing_limit = table.Column<int>(type: "int", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_manual_check_listing_preference", x => new { x.user_id, x.preset_id });
                table.ForeignKey("FK_manual_check_listing_preference_AspNetUsers_user_id", x => x.user_id,
                    "AspNetUsers", "Id", onDelete: ReferentialAction.Cascade);
                table.ForeignKey("FK_manual_check_listing_preference_manual_check_preset_preset_id", x => x.preset_id,
                    "manual_check_preset", "id", onDelete: ReferentialAction.Cascade);
            });
        migrationBuilder.CreateIndex("IX_manual_check_listing_preference_preset_id", "manual_check_listing_preference", "preset_id");

        migrationBuilder.AddColumn<int>(
            name: "listing_limit",
            table: "manual_check_combination",
            type: "int",
            nullable: true);

        migrationBuilder.AddColumn<bool>(
            name: "is_active",
            table: "manual_check_preset",
            type: "bit",
            nullable: false,
            defaultValue: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(name: "manual_check_listing_preference");
        migrationBuilder.DropColumn(name: "listing_limit", table: "manual_check_combination");
        migrationBuilder.DropColumn(name: "is_active", table: "manual_check_preset");
    }
}
