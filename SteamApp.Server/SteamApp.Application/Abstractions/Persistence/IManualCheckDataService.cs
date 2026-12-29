using SteamApp.Contracts.ManualCheck;
using SteamApp.Contracts.AutomaticQueue;
using SteamApp.Contracts.Pagination;
using SteamApp.Domain.Enums;

namespace SteamApp.Application.Abstractions.Persistence;

public interface IManualCheckDataService
{
    Task<bool> ClaimAndSkipAsync(long runId, int index, ManualCheckSetupDto setup, CancellationToken cancellationToken);
    Task<bool> RequeueAsync(string userId, long id, bool isQueue, long listId, long productId, CancellationToken cancellationToken);
    Task<List<PendingProduct>> PendingAsync(string userId, long id, bool isQueue, CancellationToken cancellationToken);
    Task<bool> SkipAsync(string userId, long id, bool isQueue, long listId, long productId, bool persistent, CancellationToken cancellationToken);
    Task<List<long>> ExclusionsAsync(string userId, long listId, CancellationToken cancellationToken);
    Task RestoreAsync(string userId, long listId, long productId, CancellationToken cancellationToken);

    Task<List<ManualCheckCombinationDto>> GetCombinationsAsync(string userId, long gameId, CancellationToken cancellationToken);
    Task<ManualCheckCombinationDto> SaveCombinationAsync(string userId, ManualCheckCombinationDto input, CancellationToken cancellationToken);
    Task<List<long>> GetFavoriteProductIdsAsync(string userId, long gameUrlId, CancellationToken cancellationToken);
    Task<IReadOnlyList<ManualCheckConditionOperatorDto>> GetConditionOperatorsAsync(CancellationToken cancellationToken);
    Task<IReadOnlyList<ManualCheckPresetDto>> GetPresetsAsync(long? gameId, CancellationToken cancellationToken);
    Task<IReadOnlyList<ManualCheckPresetDto>> GetPresetsAsync(string userId, long? gameId, CancellationToken cancellationToken);
    Task<IReadOnlyList<ManualCheckPresetDto>> GetPresetsAsync(string userId, long? gameId, long? gameUrlId, CancellationToken cancellationToken);
    Task<ManualCheckPresetDto> CreatePresetAsync(ManualCheckPresetWriteDto input, CancellationToken cancellationToken);
    Task<ManualCheckPresetDto> CreatePresetAsync(string userId, ManualCheckPresetWriteDto input, CancellationToken cancellationToken);
    Task AssignGlobalPresetsAsync(string userId, long gameUrlId, long[] presetIds, CancellationToken cancellationToken);

    Task<ManualCheckPresetDto> CreateGlobalPresetAsync(string administratorUserId, ManualCheckPresetWriteDto input, CancellationToken cancellationToken);
    Task<ManualCheckPresetDto> UpdatePresetAsync(long id, ManualCheckPresetWriteDto input, CancellationToken cancellationToken);
    Task<ManualCheckPresetDto> UpdatePresetAsync(string userId, long id, ManualCheckPresetWriteDto input, CancellationToken cancellationToken);
    Task<ManualCheckPresetDto> UpdateGlobalPresetAsync(string administratorUserId, long id, ManualCheckPresetWriteDto input, CancellationToken cancellationToken);
    Task<ManualCheckPresetDto> ClonePresetAsync(string userId, long id, CancellationToken cancellationToken);
    Task DeletePresetAsync(string userId, long id, CancellationToken cancellationToken);
    Task DeleteGlobalPresetAsync(long id, CancellationToken cancellationToken);
    Task<ManualCheckRunSummaryDto> CreateRunAsync(
        string userId,
        long gameUrlId,
        long? presetId,
        ManualCheckPresetCombinationWriteDto? presetCombination,
        bool bypassCache,
        IReadOnlyList<long>? productIds,
        CancellationToken cancellationToken);
    Task<ManualCheckSetupDto> PrepareRunSetupAsync(
        string userId,
        long gameUrlId,
        long? presetId,
        ManualCheckPresetCombinationWriteDto? presetCombination,
        AutomaticQueuePrivateTemplateDto? privateTemplate,
        bool bypassCache,
        IReadOnlyList<long>? productIds,
        CancellationToken cancellationToken);
    Task<ManualCheckRunSummaryDto> CreateManualRunFromSetupAsync(
        ManualCheckSetupDto setup,
        CancellationToken cancellationToken);
    Task<ManualCheckRunSummaryDto> CreateRunFromSetupAsync(
        ManualCheckSetupDto setup,
        CancellationToken cancellationToken);
    Task<ManualCheckRunSummaryDto> RerunAsync(long runId, bool isAdmin, CancellationToken cancellationToken);
    Task<ManualCheckRunDetailDto> PauseAsync(
        long runId,
        CancellationToken cancellationToken,
        AutomationPauseReasonEnum reason = AutomationPauseReasonEnum.UserRequested);
    Task<ManualCheckRunSummaryDto> ContinueAsync(long runId, bool isAdmin, CancellationToken cancellationToken);
    Task<ManualCheckRunDetailDto> UpdateListingLimitAsync(long runId, int listingLimit, CancellationToken cancellationToken);
    Task<ManualCheckRunDetailDto> CancelAsync(long runId, CancellationToken cancellationToken);
    Task<IReadOnlyList<ManualCheckRunSummaryDto>> GetRunsAsync(long? gameId, int take, CancellationToken cancellationToken);
    Task<IReadOnlyList<ManualCheckRunSummaryDto>> GetRunsAsync(string userId, long? gameId, int take, CancellationToken cancellationToken);
    Task<PagedResponse<ManualCheckRunSummaryDto>> GetRunHistoryAsync(string userId, ManualCheckHistoryPageQuery request, CancellationToken cancellationToken);
    Task<ManualCheckRunDetailDto?> GetRunAsync(long id, CancellationToken cancellationToken);
    Task<bool> UserOwnsGameAsync(string userId, long gameId, CancellationToken cancellationToken);
    Task<bool> UserOwnsGameUrlAsync(string userId, long gameUrlId, CancellationToken cancellationToken);
    Task<bool> UserOwnsPresetAsync(string userId, long presetId, CancellationToken cancellationToken);
    Task<bool> UserOwnsRunAsync(string userId, long runId, CancellationToken cancellationToken);
    Task<bool> IsQueueOwnedRunAsync(long runId, CancellationToken cancellationToken);
    Task<ManualCheckRunDetailDto?> MarkRunningAndGetRunAsync(long id, CancellationToken cancellationToken);
    Task<ManualCheckRunStatusEnum?> MarkPausedAsync(long id, CancellationToken cancellationToken);
    Task<ManualCheckRunStatusEnum?> UpdateProgressAsync(
        long id,
        int checkedProducts,
        int matchedProducts,
        int failedProducts,
        ManualCheckRunResultsDto results,
        CancellationToken cancellationToken);
    Task CompleteAsync(long id, ManualCheckRunStatusEnum status, ManualCheckRunResultsDto results, CancellationToken cancellationToken);
    Task FailAsync(long id, string errorText, ManualCheckRunResultsDto? results, CancellationToken cancellationToken);
    Task MarkInterruptedRunsFailedAsync(CancellationToken cancellationToken);
}
