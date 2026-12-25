namespace SteamApp.Contracts.GameUrlProduct
{
    public class GameUrlProductDto
    {
        public bool IsFavorite { get; set; }

        public long ProductId { get; set; }

        public string ProductName { get; set; } = null!;

        public long GameUrlId { get; set; }

        public string GameUrlName { get; set; } = null!;

        public long? ScrapingModeId { get; set; }

        public string? ScrapingModeName { get; set; }

        public string FullUrl { get; set; } = null!;

        public int CurrentStock { get; set; }
    }
}
