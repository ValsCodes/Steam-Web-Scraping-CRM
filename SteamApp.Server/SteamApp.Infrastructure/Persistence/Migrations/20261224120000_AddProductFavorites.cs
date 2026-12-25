using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace SteamApp.Infrastructure.Persistence.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20261224120000_AddProductFavorites")]
public sealed class AddProductFavorites : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "product_favorite",
            columns: table => new
            {
                user_id = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: false),
                product_id = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_product_favorite", x => new { x.user_id, x.product_id });
                table.ForeignKey("FK_product_favorite_AspNetUsers_user_id", x => x.user_id,
                    "AspNetUsers", "Id", onDelete: ReferentialAction.Cascade);
                table.ForeignKey("FK_product_favorite_product_product_id", x => x.product_id,
                    "product", "id", onDelete: ReferentialAction.Cascade);
            });
        migrationBuilder.CreateIndex("IX_product_favorite_product_id", "product_favorite", "product_id");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable("product_favorite");
    }
}
