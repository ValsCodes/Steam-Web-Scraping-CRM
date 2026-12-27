using System.Globalization;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using SteamApp.Contracts.Authentication;
using SteamApp.Infrastructure.Identity;
using SteamApp.Infrastructure.Persistence;
using SteamApp.WebAPI.Security;

namespace SteamApp.WebAPI.Endpoints.Controllers;

[ApiController]
[Route("api/[controller]")]
[EnableRateLimiting(SecurityPolicies.AuthRateLimit)]
public partial class AuthController(
    JwtSettings jwtSettings,
    IReadOnlyList<ClientDefinition> clients,
    UserManager<ApplicationUser> userManager,
    SignInManager<ApplicationUser> signInManager,
    IConfiguration configuration,
    IHostEnvironment environment,
    TimeProvider timeProvider,
    ILogger<AuthController> logger) : ControllerBase
{
    private const string AuthenticationTimeClaim = "auth_time";
    private const string ExternalProviderClaim = "steamapp_external_provider";
    private static readonly TimeSpan _maximumClockSkew = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan _maximumUserSessionDuration = TimeSpan.FromHours(1);

    [HttpPost("token")]
    [AllowAnonymous]
    public IActionResult Token([FromBody] TokenRequest req)
    {
        var client = clients.FirstOrDefault(c =>
            c.ClientId == req.ClientId &&
            ClientSecretMatches(c, req.ClientSecret));

        if (client == null)
        {
            return Unauthorized("Invalid client credentials.");
        }

        var claims = new[]
        {
            new Claim("client_id", client.ClientId),
            new Claim("scope", client.AllowedScope)
        };

        return Ok(CreateTokenResponse(claims));
    }

    [HttpPost("register")]
    [AllowAnonymous]
    public async Task<IActionResult> Register([FromBody] RegisterRequest req)
    {
        if (!RegistrationIsEnabled())
        {
            return NotFound();
        }

        var email = req.Email.Trim();
        var userName = string.IsNullOrWhiteSpace(req.UserName)
            ? email
            : req.UserName.Trim();

        var user = new ApplicationUser
        {
            UserName = userName,
            Email = email,
            PhoneNumber = NormalizeOptional(req.Phone),
            FirstName = NormalizeOptional(req.FirstName),
            LastName = NormalizeOptional(req.LastName)
        };

        IdentityResult result;
        try
        {
            result = await userManager.CreateAsync(user, req.Password);
        }
        catch (DbUpdateException exception) when (ExternalAccountRegistration.IsUniqueConflict(exception))
        {
            return Problem(statusCode: 409, title: "An account already uses that email or username.");
        }

        if (!result.Succeeded)
        {
            return ValidationProblem(CreateModelState(result));
        }

        logger.LogInformation("User registration completed successfully.");

        MarkNoStore();
        return Ok(await CreateUserTokenResponseAsync(user, timeProvider.GetUtcNow()));
    }

    [HttpPost("login")]
    [AllowAnonymous]
    public async Task<IActionResult> Login([FromBody] LoginRequest req)
    {
        var emailOrUserName = req.EmailOrUserName.Trim();
        var user = await userManager.FindByEmailAsync(emailOrUserName)
            ?? await userManager.FindByNameAsync(emailOrUserName);

        if (user == null)
        {
            return Unauthorized("Invalid user credentials.");
        }

        var result = user.TwoFactorEnabled
            ? await CheckMfaPasswordAsync(user, req.Password)
            : await signInManager.CheckPasswordSignInAsync(user, req.Password, lockoutOnFailure: true);

        if (result.IsLockedOut)
        {
            return Unauthorized("User account is locked out.");
        }

        if (!result.Succeeded)
        {
            return Unauthorized("Invalid user credentials.");
        }

        return await FinishPrimarySignInAsync(user);
    }

    [HttpPost("renew")]
    [Authorize(Policy = SecurityPolicies.UserSession)]
    [EnableRateLimiting(SecurityPolicies.ApiRateLimit)]
    public async Task<IActionResult> Renew()
    {
        MarkNoStore();
        var authenticationTime = GetAuthenticationTime();
        var now = timeProvider.GetUtcNow();

        if (authenticationTime == null ||
            authenticationTime > now.Add(_maximumClockSkew) ||
            authenticationTime.Value.Add(_maximumUserSessionDuration) <= now)
        {
            return Unauthorized("User session cannot be renewed.");
        }

        var user = await GetCurrentUserAsync();
        if (user == null || !UserSessionClaims.Matches(User, user))
        {
            return Unauthorized("User session cannot be renewed.");
        }

        return Ok(await CreateUserTokenResponseAsync(
            user, authenticationTime.Value, User.FindFirstValue(ExternalProviderClaim), HasMfaProof()));
    }

    [HttpGet("profile")]
    [EnableRateLimiting(SecurityPolicies.ApiRateLimit)]
    [Authorize(Policy = SecurityPolicies.ApiUser)]
    public async Task<IActionResult> GetProfile()
    {
        var user = await GetCurrentUserAsync();
        if (user == null)
        {
            return Unauthorized("User profile is unavailable.");
        }

        return Ok(CreateUserProfileResponse(user));
    }

    [HttpPut("profile")]
    [Authorize(Policy = SecurityPolicies.ApiUser)]
    public async Task<IActionResult> UpdateProfile([FromBody] UpdateUserProfileRequest req)
    {
        var user = await GetCurrentUserAsync();
        if (user == null)
        {
            return Unauthorized("User profile is unavailable.");
        }

        var email = req.Email.Trim();

        user.FirstName = NormalizeOptional(req.FirstName);
        user.LastName = NormalizeOptional(req.LastName);
        if (!string.Equals(user.Email, email, StringComparison.OrdinalIgnoreCase))
        {
            user.EmailConfirmed = false;
        }

        user.Email = email;
        user.UserName = string.IsNullOrWhiteSpace(req.UserName)
            ? email
            : req.UserName.Trim();
        user.PhoneNumber = NormalizeOptional(req.Phone);

        IdentityResult result;
        try
        {
            result = await userManager.UpdateAsync(user);
        }
        catch (DbUpdateException exception) when (ExternalAccountRegistration.IsUniqueConflict(exception))
        {
            return Problem(statusCode: 409, title: "An account already uses that email or username.");
        }
        if (!result.Succeeded)
        {
            return ValidationProblem(CreateModelState(result));
        }

        logger.LogInformation("User profile update completed successfully.");

        return Ok(CreateUserProfileResponse(user));
    }

    [HttpPut("profile/password")]
    [Authorize(Policy = SecurityPolicies.ApiUser)]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest req)
    {
        var user = await GetCurrentUserAsync();
        if (user == null)
        {
            return Unauthorized("User profile is unavailable.");
        }

        var result = await userManager.ChangePasswordAsync(
            user,
            req.CurrentPassword,
            req.NewPassword);

        if (!result.Succeeded)
        {
            return ValidationProblem(CreateModelState(result));
        }

        logger.LogInformation("User password change completed successfully.");

        return NoContent();
    }

    [HttpPost("profile/export")]
    [Authorize(Policy = SecurityPolicies.ApiUser)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> ExportProfile(
        [FromServices] ApplicationDbContext db, CancellationToken cancellationToken)
    {
        var user = await GetCurrentUserAsync();
        if (user is null || !UserSessionClaims.Matches(User, user))
        {
            return Unauthorized();
        }
        var now = timeProvider.GetUtcNow();
        if (GetAuthenticationTime() is not { } signedIn || signedIn > now + _maximumClockSkew ||
            now - signedIn > TimeSpan.FromMinutes(5))
        {
            return Problem(statusCode: StatusCodes.Status403Forbidden, title: "Sign in again to download your data.");
        }

        var id = user.Id;
        return Ok(new
        {
            ExportedAt = now,
            Profile = CreateUserProfileResponse(user),
            Providers = (await userManager.GetLoginsAsync(user)).Select(x => x.LoginProvider).ToArray(),
            user.EmailConfirmed,
            user.TwoFactorEnabled,
            Favorites = await db.ProductFavorites.Where(x => x.UserId == id).Select(x => x.ProductId).ToListAsync(cancellationToken),
            Votes = await db.ProductVotes.Where(x => x.UserId == id).Select(x => new { x.ProductId, x.Score }).ToListAsync(cancellationToken),
            Exclusions = await db.ProductExclusions.Where(x => x.UserId == id)
                .Select(x => new { x.GameUrlId, x.ProductId, x.IsQueue, x.RunId }).ToListAsync(cancellationToken),
            WatchList = await db.WatchList.Where(x => x.UserId == id)
                .Select(x => new { x.Name, x.GameUrlId, x.ProductId, x.RegistrationDate, x.IsActive }).ToListAsync(cancellationToken),
            WishList = await db.WishLists.Where(x => x.UserId == id)
                .Select(x => new { x.Name, x.GameId, x.Price, x.IsActive }).ToListAsync(cancellationToken),
            Combinations = await db.ManualCheckCombinations.Where(x => x.UserId == id)
                .Select(x => new { x.Name, x.GameId }).ToListAsync(cancellationToken),
            Presets = await db.ManualCheckPresets.Where(x => x.UserId == id)
                .Select(x => new { x.Name, x.GameId, x.ListingLimit }).ToListAsync(cancellationToken),
            Checks = await db.ManualCheckRuns.Where(x => x.UserId == id)
                .Select(x => new
                {
                    x.Date,
                    x.GameUrlId,
                    x.PresetName,
                    x.Status,
                    x.CheckedProducts,
                    x.SkippedProducts,
                    x.FailedProducts,
                    x.MatchedProducts
                }).ToListAsync(cancellationToken),
            Usage = await db.AutomationUsageIntervals.Where(x => x.UserId == id)
                .Select(x => new { x.StartedAtUtc, x.EndedAtUtc }).ToListAsync(cancellationToken),
            Queues = await db.AutomaticQueueDefinitions.Where(x => x.UserId == id)
                .Select(x => new { x.Name, x.CreatedAtUtc, x.UpdatedAtUtc }).ToListAsync(cancellationToken),
            QueueHistory = await db.AutomaticQueueRuns.Where(x => x.UserId == id)
                .Select(x => new { x.QueueName, x.Date, x.Status }).ToListAsync(cancellationToken),
            Feedback = await db.FeedbackRequests.Where(x => x.UserId == id)
                .Select(x => new { x.Title, x.Description, x.CreatedAtUtc, x.Status }).ToListAsync(cancellationToken)
        });
    }

    [HttpDelete("profile")]
    [Authorize(Policy = SecurityPolicies.ApiUser)]
    public Task<IActionResult> DeleteProfile(
        [FromBody] DeleteUserRequest req, [FromServices] AccountMutation accountMutation)
    {
        return accountMutation.ExecuteAsync<IActionResult>(async () =>
        {
            var user = await GetCurrentUserAsync();
            if (user == null || !UserSessionClaims.Matches(User, user))
            {
                return Unauthorized("User profile is unavailable.");
            }

            if (!await userManager.CheckPasswordAsync(user, req.Password))
            {
                return Unauthorized("Invalid user credentials.");
            }

            return await DeleteAccountAsync(user, accountMutation);
        }, HttpContext.RequestAborted);
    }

    private async Task<IActionResult> DeleteAccountAsync(ApplicationUser user, AccountMutation accountMutation)
    {
        if (accountMutation.IsConfiguredAdmin(user.Id) ||
            (await userManager.IsInRoleAsync(user, SecurityPolicies.AdminRole) &&
                (await userManager.GetUsersInRoleAsync(SecurityPolicies.AdminRole)).Count <= 1))
        {
            return Problem(statusCode: 409, title: "This administrator account cannot be deleted.");
        }

        var result = await userManager.DeleteAsync(user);
        if (!result.Succeeded)
        {
            return ValidationProblem(CreateModelState(result));
        }

        logger.LogInformation("User account deletion completed successfully.");
        return NoContent();
    }

    private async Task<AuthResponse> CreateUserTokenResponseAsync(
        ApplicationUser user,
        DateTimeOffset authenticationTime,
        string? externalProvider = null,
        bool mfaVerified = false,
        UserManager<ApplicationUser>? sessionUsers = null)
    {
        var displayName = CreateDisplayName(user)
            ?? (user.UserName != user.Id ? user.UserName : null)
            ?? user.Email
            ?? user.Id;

        var claims = new List<Claim>
        {
            new(JwtRegisteredClaimNames.Sub, user.Id),
            new(JwtRegisteredClaimNames.Jti, Guid.NewGuid().ToString()),
            new(
                AuthenticationTimeClaim,
                authenticationTime.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture),
                ClaimValueTypes.Integer64),
            new(ClaimTypes.NameIdentifier, user.Id),
            new(ClaimTypes.Name, displayName),
            new("scope", SecurityPolicies.UserScope),
            new(UserSessionClaims.Stamp, UserSessionClaims.StampDigest(user.SecurityStamp!))
        };

        if (mfaVerified)
        {
            claims.Add(new Claim(UserSessionClaims.Mfa, "true"));
        }

        if (!string.IsNullOrWhiteSpace(user.Email))
        {
            claims.Add(new Claim(ClaimTypes.Email, user.Email));
        }

        if (externalProvider != null)
        {
            claims.Add(new Claim(ExternalProviderClaim, externalProvider));
        }

        if (!string.IsNullOrWhiteSpace(user.UserName))
        {
            claims.Add(new Claim("preferred_username", user.UserName));
        }

        if (!string.IsNullOrWhiteSpace(user.FirstName))
        {
            claims.Add(new Claim("given_name", user.FirstName));
        }

        if (!string.IsNullOrWhiteSpace(user.LastName))
        {
            claims.Add(new Claim("family_name", user.LastName));
        }

        if (!string.IsNullOrWhiteSpace(user.PhoneNumber))
        {
            claims.Add(new Claim("phone_number", user.PhoneNumber));
        }

        var roles = await EnsureUserRolesAsync(user, sessionUsers ?? userManager);
        claims.AddRange(roles.Select(role => new Claim(ClaimTypes.Role, role)));

        return CreateTokenResponse(
            claims,
            authenticationTime.Add(_maximumUserSessionDuration));
    }

    private async Task<IReadOnlyCollection<string>> EnsureUserRolesAsync(
        ApplicationUser user, UserManager<ApplicationUser> sessionUsers)
    {
        var roles = new HashSet<string>(
            await sessionUsers.GetRolesAsync(user),
            StringComparer.OrdinalIgnoreCase);

        if (roles.Add(SecurityPolicies.UserRole))
        {
            await AddRoleOrThrowAsync(user, SecurityPolicies.UserRole, sessionUsers);
        }

        if (configuration.GetSection("Authentication:AdminUserIds").Get<string[]>() is { } adminIds &&
            adminIds.Any(id => string.Equals(id.Trim(), user.Id, StringComparison.Ordinal)) &&
            roles.Add(SecurityPolicies.AdminRole))
        {
            await AddRoleOrThrowAsync(user, SecurityPolicies.AdminRole, sessionUsers);
        }

        return OrderKnownRoles(roles);
    }

    private static async Task AddRoleOrThrowAsync(
        ApplicationUser user, string role, UserManager<ApplicationUser> sessionUsers)
    {
        var result = await sessionUsers.AddToRoleAsync(user, role);
        if (result.Succeeded)
        {
            return;
        }

        var errors = string.Join("; ", result.Errors.Select(x => x.Description));
        throw new InvalidOperationException(
            $"Unable to assign role '{role}' to user '{user.Id}': {errors}");
    }

    private static string[] OrderKnownRoles(IEnumerable<string> roles)
    {
        return roles
            .Select(NormalizeKnownRole)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(role => role == SecurityPolicies.UserRole ? 0 : role == SecurityPolicies.AdminRole ? 1 : 2)
            .ThenBy(role => role, StringComparer.OrdinalIgnoreCase)
            .ToArray();
    }

    private static string NormalizeKnownRole(string role)
    {
        if (string.Equals(role, SecurityPolicies.AdminRole, StringComparison.OrdinalIgnoreCase))
        {
            return SecurityPolicies.AdminRole;
        }

        if (string.Equals(role, SecurityPolicies.UserRole, StringComparison.OrdinalIgnoreCase))
        {
            return SecurityPolicies.UserRole;
        }

        return role;
    }

    private AuthResponse CreateTokenResponse(
        IEnumerable<Claim> claims,
        DateTimeOffset? maximumExpiration = null)
    {
        var issuedAtUtc = timeProvider.GetUtcNow();
        var expiresAtUtc = issuedAtUtc.AddMinutes(jwtSettings.DurationMinutes);
        if (maximumExpiration is { } sessionExpiration &&
            sessionExpiration < expiresAtUtc)
        {
            expiresAtUtc = sessionExpiration;
        }

        var key = new SymmetricSecurityKey(
            Encoding.UTF8.GetBytes(jwtSettings.Key));
        var creds = new SigningCredentials(
            key, SecurityAlgorithms.HmacSha256);

        var tokenClaims = claims.Append(new Claim(
            JwtRegisteredClaimNames.Iat,
            issuedAtUtc.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture),
            ClaimValueTypes.Integer64));

        var token = new JwtSecurityToken(
            issuer: jwtSettings.Issuer,
            audience: jwtSettings.Audience,
            claims: tokenClaims,
            expires: expiresAtUtc.UtcDateTime,
            signingCredentials: creds
        );

        return new AuthResponse
        {
            Token = new JwtSecurityTokenHandler().WriteToken(token),
            ExpiresAtUtc = expiresAtUtc.UtcDateTime
        };
    }

    private DateTimeOffset? GetAuthenticationTime()
    {
        var value = User.FindFirstValue(AuthenticationTimeClaim);
        if (!long.TryParse(
                value,
                NumberStyles.Integer,
                CultureInfo.InvariantCulture,
                out var unixTimeSeconds))
        {
            return null;
        }

        try
        {
            return DateTimeOffset.FromUnixTimeSeconds(unixTimeSeconds);
        }
        catch (ArgumentOutOfRangeException)
        {
            return null;
        }
    }

    private bool RegistrationIsEnabled()
    {
        return environment.IsDevelopment() ||
               configuration.GetValue("Authentication:AllowRegistration", false);
    }

    private async Task<ApplicationUser?> GetCurrentUserAsync()
    {
        var userId = User.FindFirstValue(ClaimTypes.NameIdentifier)
            ?? User.FindFirstValue(JwtRegisteredClaimNames.Sub);

        if (string.IsNullOrWhiteSpace(userId))
        {
            return null;
        }

        return await userManager.FindByIdAsync(userId);
    }

    private static UserProfileResponse CreateUserProfileResponse(ApplicationUser user)
    {
        return new UserProfileResponse
        {
            Id = user.Id,
            FirstName = user.FirstName,
            LastName = user.LastName,
            UserName = user.UserName,
            Email = user.Email,
            Phone = user.PhoneNumber,
            DisplayName = CreateDisplayName(user)
                ?? (user.UserName != user.Id ? user.UserName : null)
                ?? user.Email
                ?? user.Id
        };
    }

    private static string? CreateDisplayName(ApplicationUser user)
    {
        var fullName = string.Join(
            ' ',
            new[] { user.FirstName, user.LastName }
                .Where(value => !string.IsNullOrWhiteSpace(value))
                .Select(value => value!.Trim()));

        return string.IsNullOrWhiteSpace(fullName) ? null : fullName;
    }

    private static string? NormalizeOptional(string? value)
    {
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

    private static bool ClientSecretMatches(
        ClientDefinition client,
        string providedSecret)
    {
        if (string.IsNullOrWhiteSpace(providedSecret))
        {
            return false;
        }

        if (!string.IsNullOrWhiteSpace(client.ClientSecretHash))
        {
            var providedHash = Convert.ToHexString(
                SHA256.HashData(Encoding.UTF8.GetBytes(providedSecret)));

            return FixedTimeEquals(
                client.ClientSecretHash,
                providedHash,
                normalizeHex: true);
        }

        return FixedTimeEquals(client.ClientSecret, providedSecret);
    }

    private static bool FixedTimeEquals(
        string? expected,
        string provided,
        bool normalizeHex = false)
    {
        if (string.IsNullOrWhiteSpace(expected))
        {
            return false;
        }

        if (normalizeHex)
        {
            expected = expected.ToUpperInvariant();
            provided = provided.ToUpperInvariant();
        }

        var expectedBytes = Encoding.UTF8.GetBytes(expected);
        var providedBytes = Encoding.UTF8.GetBytes(provided);

        return expectedBytes.Length == providedBytes.Length &&
               CryptographicOperations.FixedTimeEquals(expectedBytes, providedBytes);
    }

    private static ModelStateDictionary CreateModelState(IdentityResult result)
    {
        var modelState = new ModelStateDictionary();

        foreach (var error in result.Errors)
        {
            modelState.AddModelError(error.Code, error.Description);
        }

        return modelState;
    }
}
