using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace SteamApp.Infrastructure.Persistence.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20261228120000_PersonalProductOrder")]
public sealed class PersonalProductOrder : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "ProductListOrders",
            columns: table => new
            {
                UserId = table.Column<string>(maxLength: 450, nullable: false),
                GameUrlId = table.Column<long>(nullable: false),
                ProductIdsJson = table.Column<string>(nullable: false),
                Revision = table.Column<Guid>(nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_ProductListOrders", x => new { x.UserId, x.GameUrlId });
                table.ForeignKey("FK_ProductListOrders_AspNetUsers_UserId", x => x.UserId,
                    "AspNetUsers", "Id", onDelete: ReferentialAction.Cascade);
                table.ForeignKey("FK_ProductListOrders_game_url_GameUrlId", x => x.GameUrlId,
                    "game_url", "id", onDelete: ReferentialAction.Cascade);
            });
        migrationBuilder.CreateIndex("IX_ProductListOrders_GameUrlId", "ProductListOrders", "GameUrlId");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable("ProductListOrders");
    }
}
