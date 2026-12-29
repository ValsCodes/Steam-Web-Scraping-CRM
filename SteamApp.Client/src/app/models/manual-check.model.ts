import { AutomationPauseReason } from './automation.model';

export type ManualCheckRunStatus =
  | 'Queued'
  | 'Running'
  | 'Succeeded'
  | 'CompletedWithErrors'
  | 'Failed'
  | 'Canceled'
  | 'PauseRequested'
  | 'Paused';

export interface ManualCheckCriterion {
  conditionOperatorId: number | null;
  conditionOperatorName?: string | null;
  openGroupCount?: number;
  closeGroupCount?: number;
  nameContains: string | null;
  valueContains: string | null;
}

export interface ManualCheckConditionOperator {
  id: number;
  name: string;
}

export type ManualCheckPriceRangeMode = 'Above' | 'Between' | 'Below';

export interface ManualCheckPriceRange {
  mode: ManualCheckPriceRangeMode;
  minimumPriceMinorUnits: number | null;
  maximumPriceMinorUnits: number | null;
}

export interface ManualCheckPresetWrite {
  isActive?: boolean;
  gameId: number;
  gameUrlIds: number[];
  itemGroupId: number | null;
  name: string;
  listingLimit: number;
  priceRange?: ManualCheckPriceRange | null;
  cooldownMinutes: number | null;
  cooldownSeconds: number | null;
  criteria: ManualCheckCriterion[];
}

export interface ManualCheckPreset extends ManualCheckPresetWrite {
  preferredListingLimit?: number | null;
  id: number;
  gameName: string | null;
  itemGroupName: string | null;
  createdAtUtc: string;
  updatedAtUtc: string;
  scope?: 'global' | 'personal';
  canEdit?: boolean;
  canClone?: boolean;
  canRun?: boolean;
}

export type ManualCheckPresetCombinationOperator = 'And' | 'Or';

export interface ManualCheckPresetCombinationTermWrite {
  presetId: number;
  operator: ManualCheckPresetCombinationOperator | null;
}

export interface ManualCheckCombination {
  id?: number;
  listingLimit?: number | null;
  gameId: number;
  name: string;
  terms: ManualCheckPresetCombinationTermWrite[];
}

export interface ManualCheckPresetCombinationWrite {
  listingLimit: number;
  priceRange?: ManualCheckPriceRange | null;
  cooldownMinutes: number | null;
  cooldownSeconds: number | null;
  terms: ManualCheckPresetCombinationTermWrite[];
}

export interface ManualCheckPresetCombinationTerm extends ManualCheckPresetCombinationTermWrite {
  presetName: string;
}

export interface ManualCheckPresetCombination extends Omit<ManualCheckPresetCombinationWrite, 'terms'> {
  terms: ManualCheckPresetCombinationTerm[];
}

export interface ManualCheckRunRequest {
  savedCombinationId?: number;
  listingLimit?: number;
  checkExcludedOnce?: boolean;
  favoritesOnly?: boolean;
  gameUrlId: number;
  presetId: number | null;
  presetCombination?: ManualCheckPresetCombinationWrite | null;
  privateTemplate?: import('./automatic-queue.model').AutomaticQueuePrivateTemplate | null;
  bypassCache: boolean;
  productIds: number[] | null;
}

export interface ManualCheckProgress {
  totalProducts: number;
  checkedProducts: number;
  matchedProducts: number;
  failedProducts: number;
}

export interface ManualCheckRunSummary {
  skippedProducts?: number;
  id: number;
  presetId: number | null;
  presetName: string;
  gameId: number;
  gameName: string | null;
  gameUrlId: number;
  gameUrlName: string | null;
  totalProducts: number;
  checkedProducts: number;
  matchedProducts: number;
  failedProducts: number;
  progress: ManualCheckProgress;
  status: ManualCheckRunStatus;
  date: string;
  startedAtUtc: string | null;
  completedAtUtc: string | null;
  durationMilliseconds: number | null;
  correlationId: string;
  errorText: string | null;
  pauseReason?: AutomationPauseReason | null;
  automaticQueueRunId?: number | null;
  automaticQueueName?: string | null;
  automaticQueueBlockIndex?: number | null;
}

export interface ManualCheckRunAccepted {
  runId: number;
  run: ManualCheckRunSummary;
}

export interface ManualCheckHistoryQuery {
  gameId?: number;
  pageNumber: number;
  fromUtc?: string;
  toUtcExclusive?: string;
}

export interface ManualCheckHistoryPage {
  items: ManualCheckRunSummary[];
  pageNumber: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
}

export interface ManualCheckProductInput {
  productId: number;
  productName: string;
  gameUrlId: number;
  gameUrlName: string;
  fullUrl: string;
  tags: string[];
  rating: number | null;
}

export interface ManualCheckSetup {
  presetId: number | null;
  presetName: string;
  gameId: number;
  gameName: string | null;
  gameUrlId: number;
  gameUrlName: string | null;
  listingLimit: number;
  priceRange?: ManualCheckPriceRange | null;
  cooldownMinutes: number | null;
  cooldownSeconds: number | null;
  bypassCache: boolean;
  requestedProductIds: number[] | null;
  presetCombination?: ManualCheckPresetCombination | null;
  criteria: ManualCheckCriterion[];
  products: ManualCheckProductInput[];
  requestedAtUtc: string;
}

export interface ManualCheckDescriptionMatch {
  name: string;
  value: string;
  color: string;
  matchedCriterionIndexes: number[];
  matchesRule?: boolean;
}

export interface ManualCheckAssetMatch {
  appId: string;
  contextId: string;
  assetId: string;
  classId: string;
  instanceId: string;
  marketName: string;
  iconUrl: string;
  priceMinorUnits?: number | null;
  priceCurrencyCode?: string | null;
  priceRangeMatched?: boolean | null;
  descriptions: ManualCheckDescriptionMatch[];
}

export interface ManualCheckAssetCheck extends ManualCheckAssetMatch {
  matched: boolean;
}

export interface ManualCheckProductResult extends ManualCheckProductInput {
  matchedAssets: ManualCheckAssetMatch[];
}

export interface ManualCheckProductTrace {
  productId: number;
  productName: string;
  fullUrl: string;
  matchEvaluated: boolean;
  matched: boolean;
  matchedAssetCount: number;
  lowestCheckedPriceMinorUnits?: number | null;
  priceCurrencyCode?: string | null;
  priceRangeMatched?: boolean | null;
  checkedAssets?: ManualCheckAssetCheck[];
  steamApiResultJson: string | null;
  durationMilliseconds: number | null;
}

export interface ManualCheckProductError {
  productId: number;
  productName: string;
  fullUrl: string;
  error: string;
  errorType?: string | null;
  httpStatusCode?: number | null;
  occurredAtUtc?: string | null;
}

export interface ManualCheckRunResults {
  matches: ManualCheckProductResult[];
  productTraces: ManualCheckProductTrace[];
  errors: ManualCheckProductError[];
}

export interface ManualCheckRunDetail extends ManualCheckRunSummary {
  setup: ManualCheckSetup;
  results: ManualCheckRunResults;
}
