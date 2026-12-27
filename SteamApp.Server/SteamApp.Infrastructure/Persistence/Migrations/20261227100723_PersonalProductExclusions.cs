using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SteamApp.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class PersonalProductExclusions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "ClaimedProducts",
                table: "manual_check_run",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<int>(
                name: "SkippedProducts",
                table: "manual_check_run",
                type: "int",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.CreateTable(
                name: "DailyFeatureCounts",
                columns: table => new
                {
                    Day = table.Column<DateOnly>(type: "date", nullable: false),
                    BatchOpens = table.Column<long>(type: "bigint", nullable: false),
                    SelectionOpens = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DailyFeatureCounts", x => x.Day);
                });

            migrationBuilder.CreateTable(
                name: "ProductExclusions",
                columns: table => new
                {
                    UserId = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: false),
                    GameUrlId = table.Column<long>(type: "bigint", nullable: false),
                    ProductId = table.Column<long>(type: "bigint", nullable: false),
                    RunId = table.Column<long>(type: "bigint", nullable: false),
                    IsQueue = table.Column<bool>(type: "bit", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductExclusions", x => new { x.UserId, x.GameUrlId, x.ProductId, x.IsQueue, x.RunId });
                    table.ForeignKey(
                        name: "FK_ProductExclusions_AspNetUsers_UserId",
                        column: x => x.UserId,
                        principalTable: "AspNetUsers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "DailyFeatureCounts");

            migrationBuilder.DropTable(
                name: "ProductExclusions");

            migrationBuilder.DropColumn(
                name: "ClaimedProducts",
                table: "manual_check_run");

            migrationBuilder.DropColumn(
                name: "SkippedProducts",
                table: "manual_check_run");
        }
    }
}
