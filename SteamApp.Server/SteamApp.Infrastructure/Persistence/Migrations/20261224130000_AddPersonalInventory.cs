using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace SteamApp.Infrastructure.Persistence.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20261224130000_AddPersonalInventory")]
public sealed class AddPersonalInventory : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "inventory_change",
            columns: table => new
            {
                id = table.Column<long>(type: "bigint", nullable: false)
                    .Annotation("SqlServer:Identity", "1, 1"),
                user_id = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: false),
                product_id = table.Column<long>(type: "bigint", nullable: false),
                game_url_id = table.Column<long>(type: "bigint", nullable: false),
                previous_stock = table.Column<int>(type: "int", nullable: false),
                new_stock = table.Column<int>(type: "int", nullable: false),
                operation = table.Column<int>(type: "int", nullable: false),
                created_at_utc = table.Column<DateTime>(type: "datetime2", nullable: false)
            },
            constraints: table => table.PrimaryKey("PK_inventory_change", x => x.id));
        migrationBuilder.CreateIndex("IX_inventory_change_user_id_product_id_game_url_id_id",
            "inventory_change", new[] { "user_id", "product_id", "game_url_id", "id" });
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable("inventory_change");
    }
}
