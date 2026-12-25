using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace SteamApp.Infrastructure.Persistence.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20261224150000_AddManualCheckCombinations")]
public sealed class AddManualCheckCombinations : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "manual_check_combination",
            columns: table => new
            {
                id = table.Column<long>(type: "bigint", nullable: false).Annotation("SqlServer:Identity", "1, 1"),
                user_id = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: false),
                game_id = table.Column<long>(type: "bigint", nullable: false),
                name = table.Column<string>(type: "nvarchar(80)", maxLength: 80, nullable: false),
                terms_json = table.Column<string>(type: "nvarchar(max)", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_manual_check_combination", x => x.id);
                table.ForeignKey("FK_manual_check_combination_AspNetUsers_user_id", x => x.user_id,
                    "AspNetUsers", "Id", onDelete: ReferentialAction.Cascade);
                table.ForeignKey("FK_manual_check_combination_game_game_id", x => x.game_id,
                    "game", "id", onDelete: ReferentialAction.Cascade);
            });
        migrationBuilder.CreateIndex("IX_manual_check_combination_user_id_game_id", "manual_check_combination", new[] { "user_id", "game_id" });
        migrationBuilder.CreateIndex("IX_manual_check_combination_game_id", "manual_check_combination", "game_id");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable("manual_check_combination");
    }
}
