using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace SteamApp.Infrastructure.Persistence.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20261224140000_AddProductVotes")]
public sealed class AddProductVotes : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "product_vote",
            columns: table => new
            {
                user_id = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: false),
                product_id = table.Column<long>(type: "bigint", nullable: false),
                score = table.Column<int>(type: "int", nullable: false)
            },
            constraints: table =>
            {
                table.CheckConstraint("CK_product_vote_score", "[score] BETWEEN 1 AND 10");
                table.PrimaryKey("PK_product_vote", x => new { x.user_id, x.product_id });
                table.ForeignKey("FK_product_vote_AspNetUsers_user_id", x => x.user_id,
                    "AspNetUsers", "Id", onDelete: ReferentialAction.Cascade);
                table.ForeignKey("FK_product_vote_product_product_id", x => x.product_id,
                    "product", "id", onDelete: ReferentialAction.Cascade);
            });
        migrationBuilder.CreateIndex("IX_product_vote_product_id", "product_vote", "product_id");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable("product_vote");
    }
}
