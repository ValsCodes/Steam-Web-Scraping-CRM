using System.ComponentModel.DataAnnotations;

namespace SteamApp.Domain.Entities;

public sealed class ProductListOrder
{
    [MaxLength(450)]
    public required string UserId { get; set; }
    public long GameUrlId { get; set; }
    public required string ProductIdsJson { get; set; }
    public Guid Revision { get; set; }
}
