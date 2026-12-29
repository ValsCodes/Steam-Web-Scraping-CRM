import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { AuthService } from '../../services/auth/auth.service';
import { HttpErrorResponse } from '@angular/common/http';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
  MatDialog,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatMenuModule } from '@angular/material/menu';
import { finalize, forkJoin, Subject, takeUntil, timeout, TimeoutError } from 'rxjs';

import {
  AutomaticQueueBlock,
  AutomaticQueueBlockDraft,
  AutomaticQueuePrivateTemplate,
  AutomaticQueueTemplateMode,
  Game,
  GameUrl,
  GameUrlProduct,
  ItemGroup,
  ManualCheckConditionOperator,
  ManualCheckCombination,
  ManualCheckPreset,
  ManualCheckPresetCombinationOperator,
  ManualCheckPresetCombinationWrite,
  ManualCheckPriceRange,
  ManualCheckPriceRangeMode,
  ManualCheckPresetWrite,
  ScrapingModeEnum,
} from '../../models';
import {
  GameService,
  GameUrlProductService,
  GameUrlService,
  ItemGroupService,
  ManualCheckService,
} from '../../services';
import { groupByItemGroup, ItemGroupSection } from '../../common/item-grouping';
import {
  createManualCheckCriterionNode,
  createManualCheckGroupNode,
  flattenManualCheckExpression,
  formatManualCheckExpression,
  MANUAL_CHECK_MAX_CRITERIA,
  MANUAL_CHECK_MAX_GROUPS,
  ManualCheckCriterionNode,
  ManualCheckGroupNode,
  normalizeManualCheckExpressionOperators,
  parseManualCheckExpression,
  validateManualCheckExpression,
} from './manual-check-expression';
import { ManualCheckExpressionEditorComponent } from './manual-check-expression-editor.component';
import { ManualCheckPresetPickerComponent, ManualCheckPresetPickerData } from './manual-check-preset-picker.component';

export interface ManualCheckSetupDialogData {
  gameId?: number;
  gameUrlId?: number;
  gameName?: string;
  gameUrlName?: string;
  gameUrls?: GameUrl[];
  preselectedPresetId?: number | null;
  managePresets?: boolean;
  createPreset?: boolean;
  runSelection?: number[] | null;
  queueBuilder?: boolean;
  initialBlock?: AutomaticQueueBlock | null;
}

export interface ManualCheckRunDialogResult {
  savedCombinationId?: number;
  listingLimit?: number;
  mode: 'run';
  favoritesOnly?: boolean;
  productIds?: number[] | null;
  presetId: number | null;
  presetCombination: ManualCheckPresetCombinationWrite | null;
  privateTemplate: AutomaticQueuePrivateTemplate | null;
  sourcePresetId: number | null;
  bypassCache: boolean;
}

export interface ManualCheckQueueDialogResult {
  mode: 'queue';
  block: AutomaticQueueBlockDraft;
}

export type ManualCheckSetupDialogResult = ManualCheckRunDialogResult | ManualCheckQueueDialogResult;

type ManualCheckPresetMode = 'Single' | 'Combination';

interface ManualCheckPresetCombinationRow {
  presetId: number | null;
  operator: ManualCheckPresetCombinationOperator | null;
}

@Component({
  selector: 'steam-manual-check-setup-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    MatDialogModule,
    MatButtonModule,
    MatMenuModule,
    ManualCheckExpressionEditorComponent,
  ],
  styles: [`
    .manual-check-dialog label.assignment-choice, .manual-check-dialog .manual-check-dialog__mode label {
      display: flex;
      flex-direction: row;
      align-items: center;
      justify-content: flex-start;
      gap: .65rem;
      padding: .5rem;
      cursor: pointer;
    }
    .manual-check-dialog .assignment-choice input, .manual-check-dialog input[type=radio] {
      width: 1rem;
      height: 1rem;
      flex: none;
      margin: 0;
    }
    .manual-check-dialog details.manual-check-dialog__list-presets {
      display: block;
      text-align: left;
      padding: 1rem;
      border: 1px solid var(--mat-sys-outline);
      border-radius: .75rem;
    }
    .manual-check-dialog .manual-check-dialog__user-presets { display: grid; width: 100%; }
    .manual-check-dialog .manual-check-dialog__mode { display: flex; width: 100%; padding: .5rem; gap: .75rem; }
    .manual-check-dialog .manual-check-dialog__mode input[type=radio], .manual-check-dialog .assignment-choice input[type=checkbox] {
      padding: 0;
      accent-color: var(--mat-sys-primary);
    }
    .manual-check-dialog .manual-check-dialog__mode label:has(input:checked) {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      border-radius: .5rem;
    }
    summary { cursor: pointer; font-weight: 600; }
    .admin-heading { padding-top: 1rem; border-top: 1px solid var(--mat-sys-outline); }
    .manual-check-dialog__combination-row:has(input[name="combinationName"]) { align-items: flex-end; }
    .manual-check-dialog__combination-row select { flex: 1; min-width: 10rem; }
    .manual-check-dialog__list-presets[open] summary { margin-bottom: .75rem; }
    .manual-check-dialog__list-presets input[type=search] { width: 100%; margin-bottom: .5rem; }
    .assignment-choice:hover { background: var(--mat-sys-surface-container-high); }
  `],
  template: `
    <h2 mat-dialog-title>{{ data.managePresets ? (data.createPreset ? 'Create shared preset' : 'Edit shared preset') : data.queueBuilder ? 'Queue block' : 'Run check' }}</h2>
    <mat-dialog-content class="manual-check-dialog">
      <p class="manual-check-dialog__source">
        {{ selectedGameName }} · {{ selectedGameUrlName }}
      </p>

      @if (adminSetup) {
        <p class="manual-check-dialog__intro">
          {{ data.queueBuilder
            ? 'Choose the source, products, and a saved or private check template for this block.'
            : data.managePresets ? 'Save criteria and defaults for the selected game.'
            : 'Choose a single preset or combine conditions for the same listing.' }}
        </p>

        @if (data.queueBuilder) {
          <section class="manual-check-dialog__queue-source">
            <label>
              <span>Game</span>
              <select name="queueGame" [(ngModel)]="selectedGameId" (ngModelChange)="queueGameChanged()">
                @for (game of games; track game.id) {
                  <option [ngValue]="game.id">{{ game.name || ('Game #' + game.id) }}</option>
                }
              </select>
            </label>
            <label>
              <span>Product List</span>
              <select name="queueGameUrl" [(ngModel)]="selectedGameUrlId" (ngModelChange)="queueGameUrlChanged()">
                @for (gameUrl of eligibleGameUrls; track gameUrl.id) {
                  <option [ngValue]="gameUrl.id">{{ gameUrl.name || ('Product List #' + gameUrl.id) }}</option>
                }
              </select>
            </label>
          </section>
        }
      }

      <ng-template #cacheControl>
        <fieldset>
          <legend>Steam response cache</legend>
          <label class="manual-check-dialog__radio">
            <input
              type="checkbox"
              name="manualCheckBypassCache"
              [(ngModel)]="bypassCache"
              aria-describedby="manualCheckBypassCacheDescription" />
            <span>
              <strong>Refresh Steam data</strong><br />
              <small id="manualCheckBypassCacheDescription">
                Bypass existing cached responses and replace them. Otherwise responses are reused for up to 20 minutes.
              </small>
            </span>
          </label>
        </fieldset>
      </ng-template>

      <ng-template #myCombinations>
          @if (combinationLoadFailed) {
            <p role="status">Saved combinations could not be loaded. You can still build a new check.</p>
          }
          @if (savedCombinations.length) {
            <label>My combined presets
              <select [(ngModel)]="loadedCombination" (ngModelChange)="openCombination($event)">
                <option [ngValue]="null">Load a saved combination…</option>
                @for (saved of savedCombinations; track $index) {
                  <option [ngValue]="saved" [disabled]="!combinationAvailable(saved)">{{ saved.name }}{{ combinationAvailable(saved) ? '' : ' · Unavailable preset' }}</option>
                }
              </select>
            </label>
          }
      </ng-template>

      @if (loading) {
        <div class="manual-check-dialog__loading" role="status" aria-live="polite">
          <span class="manual-check-dialog__spinner" aria-hidden="true"></span>
          <span>Loading presets…</span>
        </div>
      } @else if (loadError) {
        <div class="manual-check-dialog__callout manual-check-dialog__callout--error" role="alert">
          <strong>Presets could not be loaded</strong>
          <span>{{ errorMessage }}</span>
          <button title="Try loading presets again" mat-stroked-button type="button" (click)="loadPresets()">Try again</button>
        </div>
      } @else {
        @if (!data.managePresets) {
        <fieldset class="manual-check-dialog__mode" [disabled]="busy">
          <legend>Check type</legend>
          <label class="manual-check-dialog__radio">
            <input type="radio" name="checkType" [checked]="singleCheck" (change)="chooseCheck('Single')" />
            Single check
          </label>
          <label class="manual-check-dialog__radio">
            <input type="radio" name="checkType" [checked]="!singleCheck" (change)="chooseCheck('Combination')"
              [disabled]="presets.length < 2 && !savedCombinations.length" />
            Combined check
          </label>
        </fieldset>
        }
        @if (!singleCheck && !data.queueBuilder) {
          <ng-container *ngTemplateOutlet="myCombinations" />
        }
        @if (!adminSetup) {
          @if (!presets.length) {
            <p role="status">No presets available for this Product List. Ask an admin to assign one for this list.</p>
          } @else {
            <p>Choose a single preset or combine conditions for the same listing.</p>
          }
          <fieldset class="manual-check-dialog__user-presets" [disabled]="busy">
          @if (combinationRows.length > 1) {
          <fieldset class="manual-check-dialog__mode">
            <legend>Conditions</legend>
            <label><input type="radio" name="match" [checked]="matchMode === 'Or'" (change)="setMatch('Or')" /> Match any</label>
            <label><input type="radio" name="match" [checked]="matchMode === 'And'" (change)="setMatch('And')" /> Match all</label>
          </fieldset>
          <details [open]="matchMode === 'Mixed'" (toggle)="advanced = $any($event.target).open">
            <summary>Choose AND or OR for each condition</summary>
            <p>Combine the first two presets, then apply each operator in order to the result so far.</p>
          </details>
          }
          @for (row of combinationRows; track $index; let index = $index) {
            <div class="manual-check-dialog__combination-row">
              @if (index > 0) {
                @if (advanced || matchMode === 'Mixed') {
                  <select aria-label="Operator" [(ngModel)]="row.operator" (ngModelChange)="matchMode = 'Mixed'">
                    <option value="And">AND</option>
                    <option value="Or">OR</option>
                  </select>
                } @else {
                  <strong>{{ row.operator === 'And' ? 'AND' : 'OR' }}</strong>
                }
              }
              <select [attr.aria-label]="'Preset ' + (index + 1)" [(ngModel)]="row.presetId" (ngModelChange)="memberLimitDraft = undefined">
                <option [ngValue]="null">Choose a preset</option>
                @if (row.presetId !== null && !available(row.presetId)) {
                  <option [ngValue]="row.presetId">Unavailable preset #{{ row.presetId }}</option>
                }
                @for (group of memberPresetGroups; track group.itemGroupId) {
                  <optgroup [label]="group.name">
                    @for (preset of group.items; track preset.id) {
                      <option [ngValue]="preset.id">{{ preset.name }}</option>
                    }
                  </optgroup>
                }
              </select>
              @if (combinationRows.length > 1 && (advanced || matchMode === 'Mixed')) {
                <button title="Change the order of conditions" mat-button type="button" (click)="moveCombinationRow(index, -1)" [disabled]="index === 0">Up</button>
                <button title="Change the order of conditions" mat-button type="button" (click)="moveCombinationRow(index, 1)" [disabled]="index === combinationRows.length - 1">Down</button>
              }
              @if (combinationRows.length > 1) {
                <button title="Remove this preset from the combination" mat-button type="button" (click)="removeCombinationRow(index)">Remove</button>
              }
            </div>
          }
          @if (combinationRows.length > 1) {
          <button title="Add another preset to this combination" mat-stroked-button type="button" (click)="addCombinationRow()"
            [disabled]="combinationRows.length >= combinationLimit || combinationRows.length >= presets.length">Add preset</button>
          }
          <section class="manual-check-dialog__listing-limit">
            <strong>Listings to check</strong>
            <div class="manual-check-dialog__listing-limit-controls">
              @for (limit of quickLimits; track limit) {
                <button mat-stroked-button type="button" [attr.aria-pressed]="memberLimit === limit"
                  [class.manual-check-dialog__quick-option--active]="memberLimit === limit"
                  (click)="memberLimitDraft = limit">Top {{ limit }}</button>
              }
              <label>Custom Top X
                <input name="memberListingLimit" aria-label="Listings to check per product, cheapest first"
                  type="number" min="1" max="2147483647" step="1" [ngModel]="memberLimit"
                  (ngModelChange)="memberLimitDraft = $event" [attr.aria-invalid]="!validMemberLimit" />
              </label>
            </div>
          </section>
          @if (userValidation) {
            <p role="alert" class="manual-check-dialog__validation">{{ userValidation }}</p>
          } @else if (combinationRows.length > 1) {
            <p aria-live="polite">{{ combinationPreview }}</p>
            <div class="manual-check-dialog__combination-row">
              <label>Combination name <input name="combinationName" maxlength="80" [(ngModel)]="combinationName" /></label>
              <button title="Save this combination for your account" mat-stroked-button type="button" [disabled]="!combinationName.trim() || busy" (click)="saveCombination()">Save</button>
            </div>
          }
          </fieldset>
          @if (canRefreshSteam) {
            <ng-container *ngTemplateOutlet="cacheControl" />
          }
        } @else {
        @if (assignedPresets.length === 0) {
          <div class="manual-check-dialog__callout">
            <strong>No presets assigned to this Product List</strong>
            <span>Use another preset or configure a new one-off check.</span>
          </div>
        }

        @if (presetMode === 'Single') {
          @if (!data.managePresets) {
          <label>
            <span>Saved preset</span>
            <select
              name="manualCheckPreset"
              [ngModel]="selectedPresetId"
              (ngModelChange)="selectPresetFromUi($event)">
              <option [ngValue]="null">{{ hasCheckConfiguration ? (data.queueBuilder ? 'Private template' : 'One-off check') : 'Select a preset' }}</option>
              @for (group of presetGroups; track group.itemGroupId) {
                <optgroup [label]="group.name">
                  @for (preset of group.items; track preset.id) {
                    <option [ngValue]="preset.id">{{ preset.name }}{{ preset.gameUrlIds.includes(selectedGameUrlId ?? -1) ? '' : ' · This check only' }}</option>
                  }
                </optgroup>
              }
            </select>
          </label>

          @if (isSelectedPresetUnassigned) {
            <small class="manual-check-dialog__one-off">Unassigned · This check only</small>
          }
          <div class="manual-check-dialog__browse-actions">
            <button title="Browse presets for this game" mat-stroked-button type="button" (click)="openPresetPicker()" [disabled]="busy || creatingItemGroup || selectedGameUrlId === null">Use another preset…</button>
            <button title="Start with an empty check setup" mat-button type="button" (click)="createNewFromUi()" [disabled]="busy || creatingItemGroup">New one-off check</button>
          </div>
          }
        } @else {
          <section class="manual-check-dialog__combination" aria-labelledby="manualCheckCombinationLabel">
            <div>
              <strong id="manualCheckCombinationLabel">Preset combination</strong>
              <p>Each preset keeps its own criteria. The combined result is evaluated against the same listing asset.</p>
            </div>

            @for (row of combinationRows; track $index; let index = $index) {
              <div class="manual-check-dialog__combination-row">
                @if (index > 0) {
                  <select [name]="'combinationOperator' + index" [(ngModel)]="row.operator" (ngModelChange)="combinationChanged()" aria-label="Combination operator">
                    <option value="And">AND</option>
                    <option value="Or">OR</option>
                  </select>
                } @else {
                  <strong>Start with</strong>
                }
                <select [name]="'combinationPreset' + index" [ngModel]="row.presetId" (ngModelChange)="selectCombinationPreset(index, $event)" aria-label="Combined preset">
                  <option [ngValue]="null">Select a preset</option>
                  @for (group of combinationPresetGroups(index); track group.itemGroupId) {
                    <optgroup [label]="group.name">
                      @for (preset of group.items; track preset.id) {
                        <option [ngValue]="preset.id">{{ preset.name }}</option>
                      }
                    </optgroup>
                  }
                </select>
                <button title="Browse presets for this game" mat-button type="button" (click)="openPresetPicker(index)" [disabled]="busy || selectedGameUrlId === null">Use another preset…</button>
                @if (isPresetUnassigned(row.presetId)) { <small>Unassigned · This check only</small> }
                <button title="Change the order of conditions" mat-button type="button" (click)="moveCombinationRow(index, -1)" [disabled]="index === 0">Up</button>
                <button title="Change the order of conditions" mat-button type="button" (click)="moveCombinationRow(index, 1)" [disabled]="index === combinationRows.length - 1">Down</button>
                <button title="Remove this preset from the combination" mat-button type="button" color="warn" (click)="removeCombinationRow(index)" [disabled]="combinationRows.length <= 2">Remove</button>
              </div>
            }
            <button title="Add another preset to this combination" mat-stroked-button type="button" (click)="addCombinationRow()" [disabled]="combinationRows.length >= combinationLimit || combinationRows.length >= presets.length">Add preset</button>
            <div class="manual-check-dialog__expression-preview" aria-live="polite">
              <strong>Combination preview</strong>
              <code>{{ combinationPreview }}</code>
              <small>Evaluation is strictly left-to-right. Top-level parentheses are not supported.</small>
            </div>
            @if (!combinationValidation.isValid) {
              <p class="manual-check-dialog__validation" role="alert">{{ combinationValidation.message }}</p>
            }
            @if (!data.queueBuilder && combinationValidation.isValid) {
              <div class="manual-check-dialog__combination-row">
                <label>Combination name <input name="combinationName" maxlength="80" [(ngModel)]="combinationName" /></label>
                <button title="Save these conditions for your account" mat-stroked-button type="button" [disabled]="!combinationName.trim() || busy" (click)="saveCombination()">Save</button>
              </div>
            }
          </section>
        }

        <section class="manual-check-dialog__summary" aria-label="Check settings summary">
          <strong>{{ settingsSummary }}</strong>
          @if (dirty && hasCheckConfiguration) {
            <small role="status">Unsaved changes · Applies to this check only</small>
          }
        </section>
        <section class="manual-check-dialog__listing-limit" aria-labelledby="manualCheckListingLimitLabel">
          <div>
            <strong id="manualCheckListingLimitLabel">Listings to check</strong>
            <p>Set Top X for this check. Cheapest listings are checked first. Changes are only kept if you explicitly save the preset.</p>
          </div>
          <div class="manual-check-dialog__listing-limit-controls">
            <button title="Limit how many listings are checked per product"
              mat-stroked-button
              type="button"
              [class.manual-check-dialog__quick-option--active]="listingLimit === 10"
              (click)="setListingLimit(10)">
              Top 10
            </button>
            <button title="Limit how many listings are checked per product"
              mat-stroked-button
              type="button"
              [class.manual-check-dialog__quick-option--active]="listingLimit === 20"
              (click)="setListingLimit(20)">
              Top 20
            </button>
            <label>
              <span>Custom Top X</span>
              <input
                type="number"
                name="manualCheckListingLimit"
                min="1"
                max="2147483647"
                step="1"
                [ngModel]="listingLimit"
                (ngModelChange)="setListingLimit($event)"
                [attr.aria-invalid]="!isListingLimitValid" />
            </label>
          </div>
          @if (!isListingLimitValid) {
            <p class="manual-check-dialog__validation" role="alert">Enter a positive whole number.</p>
          }
        </section>
        @if (!data.queueBuilder && data.runSelection !== undefined) {
          <fieldset class="manual-check-dialog__products">
            <legend>Products for this Product List</legend>
            <strong>{{ selectedProductIds.size }} products from the grid</strong>
            @if (productsLoading) {
              <small>Loading active products…</small>
            } @else if (productLoadFailed) {
              <small role="alert">Unable to load products. Reopen this check to retry.</small>
            } @else if (productSelectionMode === 'favorites' && favoriteCount === 0) {
              <small>Star an active product on this Product List to check favorites.</small>
            }
          </fieldset>
        }

        @if (adminSetup) {
        @if (data.queueBuilder) {
          <fieldset class="manual-check-dialog__products">
            <legend>Products</legend>
            <label class="manual-check-dialog__radio">
              <input type="radio" name="queueProducts" value="all" [(ngModel)]="productSelectionMode" />
              <span>All active products (default)</span>
            </label>
            <label class="manual-check-dialog__radio">
              <input type="radio" name="queueProducts" value="selected" [(ngModel)]="productSelectionMode" />
              <span>Select products</span>
            </label>
            @if (productSelectionMode === 'selected') {
              <input name="queueProductSearch" [(ngModel)]="productSearch" placeholder="Filter products" />
              <div class="manual-check-dialog__product-list">
                @for (product of filteredProducts; track product.productId) {
                  <label class="manual-check-dialog__radio">
                    <input
                      type="checkbox"
                      [checked]="selectedProductIds.has(product.productId)"
                      (change)="setProductSelected(product.productId, $any($event.target).checked)" />
                    <span>{{ product.productName || ('Product #' + product.productId) }}</span>
                  </label>
                }
              </div>
              <small>{{ selectedProductIds.size }} product(s) selected</small>
            }
          </fieldset>
        }

        @if (data.managePresets) {
          <h3 class="admin-heading">Shared settings</h3>
        } @else {
          <h3 class="admin-heading">Run settings</h3>
        }
        @if (adminSetup && selectedGameUrlId !== null && data.managePresets) {
          <details class="manual-check-dialog__list-presets">
            <summary>Available presets for {{ selectedGameUrlName }}</summary>
            <p>Choose which shared presets users can run on this Product List.</p>
            <input type="search" aria-label="Search shared presets" placeholder="Search shared presets"
              [(ngModel)]="assignmentSearch" [ngModelOptions]="{ standalone: true }" />
            @for (preset of presets; track preset.id) {
              @if (preset.scope === 'global' && preset.name.toLowerCase().includes(assignmentSearch.trim().toLowerCase())) {
                <label class="assignment-choice">
                  <input type="checkbox" [disabled]="busy" [checked]="listAssignments.has(preset.id)"
                    (change)="toggleListAssignment(preset.id)" />
                  {{ preset.name }}
                </label>
              }
            }
            <button type="button" mat-flat-button [disabled]="busy || !assignmentsChanged"
              title="Save shared presets for this Product List" (click)="saveListAssignments()">Save assignments</button>
            <button title="Start with an empty check setup, then save as a shared preset" type="button" mat-button
              [disabled]="busy" (click)="createNewFromUi()">New shared preset</button>
          </details>
        }
        @if (!data.managePresets) {
          <ng-container *ngTemplateOutlet="cacheControl" />
        }
        }
        <details class="manual-check-dialog__details" [open]="detailsExpanded()" (toggle)="detailsExpanded.set($any($event.target).open)">
          <summary>{{ data.managePresets ? 'Preset settings' : 'Preset details and check overrides' }}</summary>
          <div class="manual-check-dialog__detail-fields">
            @if (presetMode === 'Single') {
              @if (isSelectedPresetReadOnly && data.managePresets) {
                <div class="manual-check-dialog__callout" role="status">
                  <strong>Global preset</strong>
                  <span>You can adjust this check or save a personal copy. Starting uses your changes once.</span>
                  @if (canManageGlobalPreset) {
                    <span>As an admin, you can also save changes to this global preset for everyone, including its Product List assignments.</span>
                  }
                </div>
              }

              <label>
                <span>{{ data.queueBuilder && templateMode === 'PrivateTemplate' ? 'Private template name' : 'Preset name' }}</span>
                <input
                  name="manualCheckPresetName"
                  maxlength="100"
                  [(ngModel)]="name"
                  (ngModelChange)="markDirty()"
                  placeholder="Preset name" />
              </label>

              @if (data.managePresets) {
                <label>
                  <span>Preset group</span>
                  <select
                    name="manualCheckPresetItemGroup"
                    [(ngModel)]="itemGroupId"
                    (ngModelChange)="markMetadataDirty()">
                    <option [ngValue]="null">No group</option>
                    @for (itemGroup of itemGroups; track itemGroup.id) {
                      <option [ngValue]="itemGroup.id">{{ itemGroup.name }}</option>
                    }
                  </select>
                </label>

                <button mat-button type="button" (click)="showGroupCreation.set(!showGroupCreation())">{{ showGroupCreation() ? 'Cancel group creation' : 'Create group' }}</button>
                @if (showGroupCreation()) {
                  <section class="manual-check-dialog__item-group-create">
                    <label>
                      <span>Create a new group</span>
                      <input
                        name="manualCheckNewItemGroupName"
                        maxlength="255"
                        [(ngModel)]="newItemGroupName"
                        placeholder="Group name" />
                    </label>
                    <button title="Save the new item group"
                      mat-stroked-button
                      type="button"
                      (click)="createItemGroup()"
                      [disabled]="!newItemGroupName.trim() || creatingItemGroup || busy">
                      {{ creatingItemGroup ? 'Creating...' : 'Create group' }}
                    </button>
                  </section>
                }

                <details class="manual-check-dialog__assignments">
                  <summary>
                    <strong>Available for Product Lists</strong>
                    <span class="manual-check-dialog__assignment-summary">
                      @for (gameUrl of selectedPresetAssignmentGameUrls; track gameUrl.id) {
                        <span class="manual-check-dialog__assignment-chip">
                          {{ gameUrl.name || ('Product List #' + gameUrl.id) }}{{ gameUrl.isActive ? '' : ' (inactive)' }}
                        </span>
                      } @empty {
                        <span class="manual-check-dialog__assignment-empty">No URLs selected</span>
                      }
                    </span>
                  </summary>
                  <fieldset class="manual-check-dialog__assignment-options">
                    <legend>Select Product Lists</legend>
                    @for (gameUrl of presetAssignmentGameUrls; track gameUrl.id) {
                      <label class="manual-check-dialog__radio">
                        <input
                          type="checkbox"
                          [checked]="selectedPresetGameUrlIds.has(gameUrl.id)"
                          (change)="setPresetGameUrlAssigned(gameUrl.id, $any($event.target).checked)" />
                        <span>{{ gameUrl.name || ('Product List #' + gameUrl.id) }}{{ gameUrl.isActive ? '' : ' (inactive)' }}</span>
                      </label>
                    }
                    @if (selectedPresetGameUrlIds.size === 0) {
                      <p class="manual-check-dialog__validation" role="alert">Unassigned shared presets are visible only to admins.</p>
                    }
                  </fieldset>
                </details>
              }
            }
            <section class="manual-check-dialog__price-check" aria-labelledby="manualCheckPriceCheckLabel">
              <div>
                <strong id="manualCheckPriceCheckLabel">Price check</strong>
                <p>Compare the cheapest checked Steam listing, including fees, in EUR.</p>
              </div>
              <div class="manual-check-dialog__price-check-controls">
                <label>
                  <span>Range</span>
                  <select
                    name="manualCheckPriceRangeMode"
                    [(ngModel)]="priceRangeMode"
                    (ngModelChange)="priceRangeChanged()">
                    <option value="Any">Any price</option>
                    <option value="Above">Above (&gt;)</option>
                    <option value="Between">Between (inclusive)</option>
                    <option value="Below">Below (&lt;)</option>
                  </select>
                </label>
                @if (priceRangeMode === 'Above' || priceRangeMode === 'Between') {
                  <label>
                    <span>{{ priceRangeMode === 'Above' ? 'Above €' : 'Minimum €' }}</span>
                    <input
                      type="number"
                      name="manualCheckMinimumPrice"
                      min="0"
                      step="0.01"
                      [(ngModel)]="minimumPriceEuros"
                      (ngModelChange)="priceRangeChanged()" />
                  </label>
                }
                @if (priceRangeMode === 'Below' || priceRangeMode === 'Between') {
                  <label>
                    <span>{{ priceRangeMode === 'Below' ? 'Below €' : 'Maximum €' }}</span>
                    <input
                      type="number"
                      name="manualCheckMaximumPrice"
                      min="0"
                      step="0.01"
                      [(ngModel)]="maximumPriceEuros"
                      (ngModelChange)="priceRangeChanged()" />
                  </label>
                }
              </div>
              @if (!isPriceRangeValid) {
                <p class="manual-check-dialog__validation" role="alert">
                  Enter non-negative EUR values with no more than two decimals, and keep the minimum at or below the maximum.
                </p>
              }
            </section>

            <section class="manual-check-dialog__cooldown" aria-labelledby="manualCheckCooldownLabel">
              <label class="manual-check-dialog__radio">
                <input
                  type="checkbox"
                  name="manualCheckCustomCooldown"
                  [ngModel]="customCooldown"
                  (ngModelChange)="setCustomCooldown($event)" />
                <span>
                  <strong id="manualCheckCooldownLabel">Custom cooldown between product checks</strong><br />
                  <small>When disabled, the server default is used (currently 3 seconds).</small>
                </span>
              </label>
              @if (customCooldown) {
                <div class="manual-check-dialog__cooldown-controls">
                  <label>
                    <span>Minutes</span>
                    <input
                      type="number"
                      name="manualCheckCooldownMinutes"
                      min="0"
                      max="59"
                      step="1"
                      [(ngModel)]="cooldownMinutes"
                      (ngModelChange)="markDirty()" />
                  </label>
                  <label>
                    <span>Seconds</span>
                    <input
                      type="number"
                      name="manualCheckCooldownSeconds"
                      min="0"
                      max="59"
                      step="1"
                      [(ngModel)]="cooldownSeconds"
                      (ngModelChange)="markDirty()" />
                  </label>
                </div>
                @if (!isCooldownValid) {
                  <p class="manual-check-dialog__validation" role="alert">
                    Enter whole minutes and seconds between 0 and 59.
                  </p>
                }
              }
            </section>

            @if (presetMode === 'Single') {
              <steam-manual-check-expression-editor
                [root]="expressionRoot"
                [operators]="conditionOperators"
                (expressionChange)="markDirty()">
              </steam-manual-check-expression-editor>

              <section class="manual-check-dialog__expression-preview" aria-live="polite">
                <strong>Expression preview</strong>
                <code>{{ expressionPreview }}</code>
                <small>Parentheses define groups. Evaluation is strictly left-to-right inside each group.</small>
              </section>

              @if (!expressionValidation.isValid) {
                <p class="manual-check-dialog__validation" role="alert">
                  Complete every criterion and operator, populate empty groups, and keep the expression within {{ criterionLimit }} criteria and {{ groupLimit }} groups.
                </p>
              }
            }

            @if (data.managePresets && presetMode === 'Single') {
              <div class="manual-check-dialog__manage-actions">
                <button title="Save these settings as a personal preset" mat-stroked-button type="button" (click)="savePreset()"
                  [disabled]="!canSavePreset || (!dirty && !isSelectedPresetReadOnly) || busy || creatingItemGroup">
                  {{ isSelectedPresetReadOnly ? 'Save as personal preset' : selectedPresetId === null ? 'Save preset' : 'Save changes' }}
                </button>
                @if (canManageGlobalPreset || selectedPresetId === null) {
                  <button title="Save this shared preset for all assigned lists" mat-stroked-button type="button" (click)="savePreset(true)"
                    [disabled]="!isDraftValid || !dirty || busy || creatingItemGroup">
                    {{ selectedPresetId === null ? 'Create shared preset' : 'Save shared changes' }}
                  </button>
                }
                <button title="Show more preset actions" mat-button type="button" [matMenuTriggerFor]="presetMenu" [disabled]="busy || creatingItemGroup">More preset actions</button>
                <mat-menu #presetMenu="matMenu">
                  <button title="Delete the selected preset" mat-menu-item type="button" (click)="deletePreset()"
                    [disabled]="selectedPresetId === null || (isSelectedPresetReadOnly && !canManageGlobalPreset) || busy || creatingItemGroup">
                    {{ canManageGlobalPreset ? 'Delete global preset' : 'Delete' }}
                  </button>
                </mat-menu>
              </div>
            }
          </div>
        </details>
        }
        @if (errorMessage) {
          <div class="manual-check-dialog__callout manual-check-dialog__callout--error" role="alert">
            <strong>{{ presetMode === 'Combination' ? 'Could not use the combination' : 'Check needs attention' }}</strong>
            <span>{{ errorMessage }}</span>
          </div>
        }
        @if (successMessage) {
          <div class="manual-check-dialog__callout manual-check-dialog__callout--success" role="status">
            {{ successMessage }}
          </div>
        }
        @if (adminSetup && !data.managePresets && presetMode === 'Single' && dirty && selectedPresetId !== null) {
          <p class="manual-check-dialog__hint">These overrides apply to this run. Your listings limit is remembered separately.</p>
        }
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <span class="manual-check-dialog__spacer"></span>
      <button title="Close without saving" mat-button type="button" (click)="dialogRef.close()">Cancel</button>
      @if (!data.managePresets && !loading && !loadError) {
        <button title="Use the current check settings"
          mat-flat-button
          type="button"
          (click)="startOrSave()"
          [disabled]="(adminSetup ? !hasCheckConfiguration : !!userValidation) || !isQueueSelectionValid || busy || creatingItemGroup">
          {{ primaryActionLabel }}
        </button>
      }
    </mat-dialog-actions>
  `,
})
export class ManualCheckSetupDialogComponent implements OnInit {
  readonly data = inject<ManualCheckSetupDialogData>(MAT_DIALOG_DATA);
  readonly dialogRef = inject<MatDialogRef<ManualCheckSetupDialogComponent, ManualCheckSetupDialogResult>>(MatDialogRef);
  readonly criterionLimit = MANUAL_CHECK_MAX_CRITERIA;
  readonly groupLimit = MANUAL_CHECK_MAX_GROUPS;
  readonly combinationLimit = 10;
  private readonly manualCheckService = inject(ManualCheckService);
  private readonly dialogs = inject(MatDialog);
  private readonly destroyRef = inject(DestroyRef);
  private readonly currentUser = toSignal(inject(AuthService).currentUser$, { initialValue: null });
  private readonly itemGroupService = inject(ItemGroupService);
  private readonly gameService = inject(GameService);
  private readonly gameUrlService = inject(GameUrlService);
  private readonly gameUrlProductService = inject(GameUrlProductService);
  private readonly cdr = inject(ChangeDetectorRef);

  presets: ManualCheckPreset[] = [];
  memberPresetGroups: readonly ItemGroupSection<ManualCheckPreset>[] = [];
  games: Game[] = [];
  gameUrls: GameUrl[] = [];
  products: GameUrlProduct[] = [];
  selectedGameId: number | null = null;
  selectedGameUrlId: number | null = null;
  selectedPresetGameUrlIds = new Set<number>();
  templateMode: AutomaticQueueTemplateMode = 'SavedPreset';
  productSelectionMode: 'all' | 'selected' | 'favorites' = 'all';
  favoriteCount = 0;
  productsLoading = false;
  productLoadFailed = false;
  productSearch = '';
  selectedProductIds = new Set<number>();
  itemGroups: ItemGroup[] = [];
  conditionOperators: ManualCheckConditionOperator[] = [];
  presetMode: ManualCheckPresetMode = 'Single';
  combinationRows: ManualCheckPresetCombinationRow[] = [];
  selectedPresetId: number | null = null;
  itemGroupId: number | null = null;
  newItemGroupName = '';
  creatingItemGroup = false;
  name = '';
  listingLimit: number | null = 10;
  priceRangeMode: ManualCheckPriceRangeMode | 'Any' = 'Any';
  minimumPriceEuros: number | null = null;
  maximumPriceEuros: number | null = null;
  customCooldown = false;
  cooldownMinutes: number | null = 0;
  cooldownSeconds: number | null = 0;
  bypassCache = false;
  expressionRoot = this.createEmptyExpression();
  loading = true;
  loadError = false;
  busy = false;
  dirty = true;
  contentDirty = true;
  readonly detailsExpanded = signal(false);
  readonly showGroupCreation = signal(false);
  hasCheckConfiguration = false;
  private combinationDirty = false;
  errorMessage = '';
  successMessage = '';

  get adminSetup(): boolean {
    // A direct scanner check includes the grid selection. Null means all matches.
    return this.currentUser()?.isAdmin === true
      && (this.data.queueBuilder === true || this.data.managePresets === true || this.data.runSelection === undefined);
  }

  get canRefreshSteam(): boolean {
    return this.currentUser()?.isAdmin === true && !this.adminSetup;
  }

  get singleCheck(): boolean {
    return this.adminSetup ? this.presetMode === 'Single' : this.combinationRows.length === 1;
  }

  chooseCheck(mode: ManualCheckPresetMode): void {
    if (this.adminSetup) {
      this.setPresetMode(mode);
    } else if (mode === 'Single') {
      this.useSingle();
    } else {
      this.addCombinationRow();
    }
  }

  memberLimitDraft: number | null | undefined;
  readonly quickLimits = [10, 20] as const;

  private isValidListingCount(value: number | null): boolean {
    return value !== null && Number.isInteger(value) && value >= 1 && value <= 2147483647;
  }

  get validMemberLimit(): boolean {
    return this.isValidListingCount(this.memberLimit);
  }

  get unchangedCombination(): ManualCheckCombination | null {
    const saved = this.loadedCombination;
    if (!saved || saved.terms.length !== this.combinationRows.length) return null;
    return saved.terms.every((term, index) => term.presetId === this.combinationRows[index].presetId
      && (index === 0 || term.operator === this.combinationRows[index].operator)) ? saved : null;
  }

  get memberLimit(): number | null {
    if (this.memberLimitDraft !== undefined) return this.memberLimitDraft;
    if (this.combinationRows.length > 1) return this.unchangedCombination?.listingLimit ?? 10;
    const preset = this.presets.find(item => item.id === this.combinationRows[0]?.presetId);
    return preset?.preferredListingLimit ?? preset?.listingLimit ?? 10;
  }

  useSingle(): void {
    this.loadedCombination = null;
    this.memberLimitDraft = undefined;
    this.combinationName = '';
    this.combinationRows = [{ presetId: this.combinationRows[0]?.presetId ?? null, operator: null }];
    this.matchMode = 'Or';
    this.advanced = false;
  }

  matchMode: ManualCheckPresetCombinationOperator | 'Mixed' = 'Or';
  advanced = false;
  loadedCombination: ManualCheckCombination | null = null;
  combinationName = '';
  savedCombinations: ManualCheckCombination[] = [];
  combinationLoadFailed = false;

  available(id: number): boolean {
    return this.presets.some((preset) => preset.id === id && preset.canRun !== false);
  }

  get userValidation(): string {
    if (!this.validMemberLimit) return 'Enter a positive whole number of listings.';
    const missing = this.combinationRows.findIndex((row) => row.presetId !== null && !this.available(row.presetId));
    if (missing >= 0) {
      return `Selection ${missing + 1} (preset #${this.combinationRows[missing].presetId}) is unavailable. Replace or remove it.`;
    }
    if (!this.presets.length) return 'No presets available for this Product List.';
    if (this.combinationRows.length === 1) return this.combinationRows[0].presetId ? '' : 'Choose a preset.';
    return this.combinationValidation.message;
  }

  setMatch(operator: ManualCheckPresetCombinationOperator): void {
    this.matchMode = operator;
    this.combinationRows = this.combinationRows.map((row, index) => ({
      ...row, operator: index === 0 ? null : operator,
    }));
  }

  combinationAvailable(saved: ManualCheckCombination): boolean {
    return this.data.queueBuilder === true || (saved.terms.length >= 2 && saved.terms.every(term => this.available(term.presetId)));
  }

  openCombination(saved: ManualCheckCombination | null): void {
    if (!saved || !this.combinationAvailable(saved)) return;
    this.memberLimitDraft = undefined;
    if (this.adminSetup) {
      if (this.presetMode === 'Combination' && this.combinationDirty && !confirm('Replace your current conditions?')) return;
      this.setPresetMode('Combination');
      if (this.presetMode !== 'Combination') return;
      this.combinationDirty = true;
    }
    this.loadedCombination = saved;
    if (this.adminSetup && !this.data.queueBuilder) {
      this.listingLimit = saved.listingLimit ?? 10;
    }
    this.combinationRows = saved.terms.map((term) => ({ ...term }));
    this.combinationName = saved.name;
    const operator = this.combinationRows[1].operator!;
    this.matchMode = this.combinationRows.slice(1).every((row) => row.operator === operator) ? operator : 'Mixed';
    this.successMessage = '';
    this.errorMessage = '';
  }

  saveCombination(): void {
    const invalid = this.adminSetup ? !this.combinationValidation.isValid : !!this.userValidation;
    if (this.busy || invalid || !this.combinationName.trim() || this.combinationRows.length < 2) return;
    this.busy = true;
    this.errorMessage = '';
    this.successMessage = '';
    this.manualCheckService.saveCombination({
      gameId: this.selectedGameId!,
      name: this.combinationName.trim(),
      listingLimit: this.adminSetup ? this.listingLimit : this.memberLimit,
      terms: this.combinationTerms(),
    }).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.busy = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: (saved) => {
        this.savedCombinations = [...this.savedCombinations, saved];
        this.loadedCombination = saved;
        this.successMessage = `Saved “${saved.name}” privately.`;
      },
      error: (error) => { this.errorMessage = this.getError(error, 'Could not save this combination. Check that the selected presets are still available.'); },
    });
  }

  private loadSavedCombinations(): void {
    this.combinationLoadFailed = false;
    this.manualCheckService.getCombinations(this.selectedGameId!).pipe(
      timeout({ first: 15000 }),
      takeUntil(this.listChanged),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: (saved) => {
        this.savedCombinations = saved;
        this.cdr.markForCheck();
      },
      error: () => {
        this.combinationLoadFailed = true;
        this.cdr.markForCheck();
      },
    });
  }

  private eligibleForCheck(preset: ManualCheckPreset): boolean {
    return preset.canRun !== false && preset.isActive !== false
      && preset.scope !== 'personal' && this.isPresetAssigned(preset);
  }

  private loadUserPresets(): void {
    this.manualCheckService.getPresets(this.selectedGameId!, this.selectedGameUrlId ?? undefined).pipe(
      timeout({ first: 15000 }),
      takeUntil(this.listChanged),
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.loading = false;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: (presets) => {
        this.presets = presets.filter(preset => this.eligibleForCheck(preset));
        this.memberPresetGroups = groupByItemGroup(this.presets);
        const preferred = this.data.preselectedPresetId;
        const id = preferred && this.available(preferred) ? preferred : this.presets[0]?.id ?? null;
        this.combinationRows = [{ presetId: id, operator: null }];
      },
      error: (error) => {
        this.loadError = true;
        this.errorMessage = this.getError(error, 'Could not load presets for this Product List.');
      },
    });
  }

  private startUserCheck(): void {
    if (this.busy || this.userValidation || !this.isQueueSelectionValid || this.data.queueBuilder) return;
    this.busy = true;
    this.errorMessage = '';
    this.successMessage = '';
    this.manualCheckService.getPresets(this.selectedGameId!, this.selectedGameUrlId ?? undefined).pipe(
      timeout({ first: 15000 }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: (presets) => {
        this.presets = presets.filter(preset => this.eligibleForCheck(preset));
        this.memberPresetGroups = groupByItemGroup(this.presets);
        const listingLimit = this.memberLimit;
        if (listingLimit === null || this.userValidation || !this.isQueueSelectionValid) {
          this.busy = false;
          this.cdr.markForCheck();
          return;
        }
        this.selectedPresetId = this.combinationRows.length === 1 ? this.combinationRows[0].presetId : null;
        const combination = this.selectedPresetId === null ? {
          listingLimit, cooldownMinutes: null, cooldownSeconds: null, terms: this.combinationTerms(),
        } : null;
        this.closeForStart(this.selectedPresetId, combination, null);
      },
      error: () => {
        this.busy = false;
        this.errorMessage = 'Unable to verify the selected presets. Try again.';
        this.cdr.markForCheck();
      },
    });
  }

  ngOnInit(): void {
    if (this.data.queueBuilder && !this.adminSetup) return;
    if (this.data.queueBuilder) {
      this.loadQueueBuilder();
    } else {
      this.selectedGameId = this.data.gameId ?? null;
      this.selectedGameUrlId = this.data.gameUrlId ?? null;
      this.gameUrls = this.data.gameUrls ?? [];
      this.loadPresets();
      if (this.data.runSelection !== undefined && this.selectedGameUrlId !== null) {
        if (this.data.runSelection === null) {
          this.loadRunProducts(this.selectedGameUrlId, null);
        } else {
          this.productSelectionMode = 'selected';
          this.selectedProductIds = new Set(this.data.runSelection);
          this.productsLoading = false;
        }
      }
    }
  }

  get eligibleGameUrls(): GameUrl[] {
    return this.gameUrls.filter((x) =>
      x.gameId === this.selectedGameId && x.isActive && x.scrapingModeId === ScrapingModeEnum.ManualBatch);
  }

  get filteredProducts(): GameUrlProduct[] {
    const search = this.productSearch.trim().toLowerCase();
    return search ? this.products.filter((x) => (x.productName ?? '').toLowerCase().includes(search)) : this.products;
  }

  get presetAssignmentGameUrls(): GameUrl[] {
    return this.gameUrls.filter((x) =>
      x.gameId === this.selectedGameId && x.scrapingModeId === ScrapingModeEnum.ManualBatch);
  }

  get selectedPresetAssignmentGameUrls(): GameUrl[] {
    return this.presetAssignmentGameUrls.filter((x) => this.selectedPresetGameUrlIds.has(x.id));
  }

  get selectedGameName(): string {
    return this.games.find((x) => x.id === this.selectedGameId)?.name
      ?? this.data.gameName
      ?? (this.selectedGameId ? `Game #${this.selectedGameId}` : 'Select a game');
  }

  get selectedGameUrlName(): string {
    return this.gameUrls.find((x) => x.id === this.selectedGameUrlId)?.name
      ?? this.data.gameUrlName
      ?? (this.selectedGameUrlId ? `Product List #${this.selectedGameUrlId}` : 'Select a Product List');
  }

  get presetGroups(): readonly ItemGroupSection<ManualCheckPreset>[] {
    return groupByItemGroup(this.presets.filter((preset) =>
      this.isPresetAssigned(preset) || preset.id === this.selectedPresetId));
  }

  assignmentSearch = '';
  listAssignments = new Set<number>();

  private resetListAssignments(): void {
    this.assignmentSearch = '';
    this.listAssignments = new Set(this.assignedPresets.filter(p => p.scope === 'global').map(p => p.id));
  }

  get assignmentsChanged(): boolean {
    return this.presets.some(p => p.scope === 'global' && this.listAssignments.has(p.id) !== this.isPresetAssigned(p));
  }

  toggleListAssignment(id: number): void {
    if (!this.listAssignments.delete(id)) this.listAssignments.add(id);
  }

  saveListAssignments(): void {
    const listId = this.selectedGameUrlId;
    if (listId === null || !this.adminSetup || this.busy || !this.assignmentsChanged) return;
    const assignments = new Set(this.listAssignments);
    this.busy = true;
    this.errorMessage = '';
    this.successMessage = '';
    this.manualCheckService.assignGlobalPresets(listId, [...assignments]).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.busy = false;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: () => {
        if (this.selectedGameUrlId !== listId) return;
        for (const preset of this.presets) {
          if (preset.scope !== 'global' || assignments.has(preset.id) === this.isPresetAssigned(preset)) continue;
          preset.gameUrlIds = assignments.has(preset.id)
            ? [...preset.gameUrlIds, listId] : preset.gameUrlIds.filter(id => id !== listId);
          if (preset.id === this.selectedPresetId) {
            if (assignments.has(preset.id)) this.selectedPresetGameUrlIds.add(listId);
            else this.selectedPresetGameUrlIds.delete(listId);
          }
        }
        this.successMessage = 'Shared preset assignments saved.';
      },
      error: error => this.errorMessage = this.getError(error, 'Unable to save assignments.'),
    });
  }

  get assignedPresets(): ManualCheckPreset[] {
    return this.presets.filter((preset) => this.isPresetAssigned(preset));
  }

  private isPresetAssigned(preset: ManualCheckPreset): boolean {
    return this.selectedGameUrlId !== null && preset.gameUrlIds.includes(this.selectedGameUrlId);
  }

  isPresetUnassigned(id: number | null): boolean {
    const preset = this.presets.find((preset) => preset.id === id);
    return !!preset && !this.isPresetAssigned(preset);
  }

  get isSelectedPresetUnassigned(): boolean {
    return this.isPresetUnassigned(this.selectedPresetId);
  }

  combinationPresetGroups(index: number): readonly ItemGroupSection<ManualCheckPreset>[] {
    return groupByItemGroup(this.presets.filter((preset) =>
      this.isPresetAssigned(preset) || preset.id === this.combinationRows[index]?.presetId));
  }

  get settingsSummary(): string {
    if (!this.hasCheckConfiguration) return 'Choose a preset or configure a one-off check.';
    const price = this.priceRangeMode === 'Any' ? 'Any price'
      : this.priceRangeMode === 'Above' ? `Above €${this.minimumPriceEuros ?? '—'}`
      : this.priceRangeMode === 'Below' ? `Below €${this.maximumPriceEuros ?? '—'}`
      : `€${this.minimumPriceEuros ?? '—'}–€${this.maximumPriceEuros ?? '—'}`;
    const cooldown = this.customCooldown
      ? `${this.cooldownMinutes ?? 0}m ${this.cooldownSeconds ?? 0}s cooldown` : 'Default cooldown';
    const count = this.presetMode === 'Single' ? this.criteria.length : this.combinationRows.reduce(
      (total, row) => total + (this.presets.find((preset) => preset.id === row.presetId)?.criteria.length ?? 0), 0);
    return `${this.listingLimit ?? '—'} listings · ${price} · ${cooldown} · ${count} ${count === 1 ? 'criterion' : 'criteria'}`;
  }

  get canSavePreset(): boolean {
    return this.isDraftValid && this.selectedPresetGameUrlIds.size > 0;
  }

  openPresetPicker(rowIndex: number | null = null): void {
    if (this.busy || this.creatingItemGroup || this.selectedGameUrlId === null) return;
    if (rowIndex === null && this.dirty && this.hasCheckConfiguration
      && !confirm('Discard your unsaved changes when you choose another preset?')) return;
    this.dialogs.open<ManualCheckPresetPickerComponent, ManualCheckPresetPickerData, ManualCheckPreset>(
      ManualCheckPresetPickerComponent, {
        width: '620px', maxWidth: '95vw',
        data: {
          presets: this.presets,
          gameUrlId: this.selectedGameUrlId,
          accessibleGameUrlIds: this.presetAssignmentGameUrls.map((url) => url.id),
          excludedPresetIds: rowIndex === null ? [] : this.combinationRows
            .filter((_, index) => index !== rowIndex).flatMap((row) => row.presetId === null ? [] : [row.presetId]),
        },
      },
    ).afterClosed().pipe(takeUntilDestroyed(this.destroyRef)).subscribe((preset) => {
      if (!preset) return;
      if (preset.gameId !== this.selectedGameId || (!this.data.queueBuilder && preset.isActive === false)) return;
      this.presets = [...this.presets.filter((item) => item.id !== preset.id), preset];
      if (rowIndex === null) this.selectPreset(preset.id);
      else this.selectCombinationPreset(rowIndex, preset.id);
      this.cdr.markForCheck();
    });
  }

  selectCombinationPreset(index: number, id: number | null): void {
    if (!this.combinationRows[index]) return;
    this.combinationRows = this.combinationRows.map((row, rowIndex) => rowIndex === index ? { ...row, presetId: id } : row);
    this.combinationChanged();
  }

  get selectedPreset(): ManualCheckPreset | null {
    return this.selectedPresetId === null
      ? null
      : this.presets.find((preset) => preset.id === this.selectedPresetId) ?? null;
  }

  get isSelectedPresetReadOnly(): boolean {
    return this.presetMode === 'Single' && this.selectedPreset?.canEdit === false;
  }

  get canManageGlobalPreset(): boolean {
    return this.isSelectedPresetReadOnly && this.currentUser()?.isAdmin === true;
  }

  private readonly listChanged = new Subject<void>();

  loadPresets(): void {
    this.listChanged.next();
    this.loading = true;
    this.loadError = false;
    this.errorMessage = '';
    this.successMessage = '';

    if (!this.data.queueBuilder) {
      this.loadSavedCombinations();
    }
    if (!this.adminSetup) {
      this.loadUserPresets();
      return;
    }
    forkJoin({
      presets: this.manualCheckService.getPresets(this.selectedGameId!),
      itemGroups: this.itemGroupService.getByGame(this.selectedGameId!),
      conditionOperators: this.manualCheckService.getConditionOperators(),
    }).pipe(
      timeout({ first: 15000 }),
      takeUntil(this.listChanged),
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.loading = false;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: ({ presets, itemGroups, conditionOperators }) => {
        this.presets = presets.filter(preset => this.data.queueBuilder || (this.data.managePresets ? preset.scope === 'global' : preset.isActive !== false)).sort((left, right) =>
          Number(right.gameUrlIds.includes(this.selectedGameUrlId ?? -1))
          - Number(left.gameUrlIds.includes(this.selectedGameUrlId ?? -1)));
        this.resetListAssignments();
        this.itemGroups = itemGroups;
        this.conditionOperators = conditionOperators;
        const sameInitialSource = this.data.initialBlock?.gameUrlId === this.selectedGameUrlId
          && this.data.initialBlock.gameId === this.selectedGameId;
        const preferredPresetId = sameInitialSource ? this.data.initialBlock?.presetId
          : this.data.queueBuilder ? null : this.data.preselectedPresetId;
        const preferred = this.data.createPreset ? undefined : this.presets.find((x) => x.id === preferredPresetId)
          ?? this.assignedPresets[0];
        if (
          this.data.queueBuilder &&
          this.data.initialBlock?.templateMode === 'PresetCombination' &&
          sameInitialSource
        ) {
          this.applyPresetCombination(this.data.initialBlock);
        } else if (this.data.queueBuilder && sameInitialSource && this.data.initialBlock?.templateMode === 'PrivateTemplate') {
          this.applyPrivateTemplate(this.data.initialBlock);
        } else if (preferred) {
          this.selectedPresetId = preferred.id;
          this.selectPreset(preferred.id);
        } else {
          this.newPreset();
          this.hasCheckConfiguration = !!this.data.createPreset;
          this.dirty = false;
          this.detailsExpanded.set(false);
          if (preferredPresetId !== null && preferredPresetId !== undefined) {
            this.errorMessage = 'The selected preset is no longer available.';
          }
        }
        if (this.data.managePresets) {
          this.detailsExpanded.set(true);
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.loadError = true;
        this.errorMessage = this.getError(error, 'Unable to load presets.');
        this.cdr.markForCheck();
      },
    });
  }

  get isDraftValid(): boolean {
    if (this.presetMode === 'Combination') {
      return this.combinationValidation.isValid
        && this.isListingLimitValid
        && this.isPriceRangeValid
        && this.isCooldownValid;
    }

    return this.name.trim().length >= 1
      && this.name.trim().length <= 100
      && this.isListingLimitValid
      && this.isPriceRangeValid
      && this.isCooldownValid
      && this.expressionValidation.isValid;
  }

  private loadRunProducts(gameUrlId: number, selection: number[] | null): void {
    this.productsLoading = true;
    this.productSelectionMode = selection === null ? 'all' : 'selected';
    this.gameUrlProductService.existsByGameUrl(gameUrlId).pipe(
      takeUntil(this.listChanged),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: (products) => {
        this.products = products.filter((product) => product.isActive);
        this.favoriteCount = this.products.filter((product) => product.isFavorite).length;
        const active = new Set(this.products.map((product) => product.productId));
        this.selectedProductIds = new Set((selection ?? []).filter((id) => active.has(id)));
        this.productsLoading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.productsLoading = false;
        this.productLoadFailed = true;
        this.cdr.markForCheck();
      },
    });
  }

  get isQueueSelectionValid(): boolean {
    if (!this.data.queueBuilder) {
      if (this.data.runSelection !== undefined) {
        if (this.data.runSelection !== null) {
          return this.selectedGameUrlId === this.data.gameUrlId &&
            this.data.runSelection.length > 0 && this.data.runSelection.length <= 10000;
        }
        return this.selectedGameUrlId !== null && this.products.length > 0 &&
          (this.productSelectionMode === 'all' ||
            (this.productSelectionMode === 'favorites' && this.favoriteCount > 0) ||
            (this.productSelectionMode === 'selected' && this.selectedProductIds.size > 0));
      }
      return this.selectedGameUrlId !== null;
    }
    return this.selectedGameId !== null
      && this.selectedGameUrlId !== null
      && (this.productSelectionMode === 'all' || this.selectedProductIds.size > 0)
      && (this.templateMode === 'PrivateTemplate' ||
        (this.templateMode === 'PresetCombination' && this.combinationValidation.isValid) ||
        this.selectedPresetId !== null);
  }

  get expressionValidation() {
    return validateManualCheckExpression(
      this.expressionRoot,
      new Set(this.conditionOperators.map((operator) => operator.id)),
    );
  }

  get expressionPreview(): string {
    return formatManualCheckExpression(this.expressionRoot, this.conditionOperators);
  }

  get combinationPreview(): string {
    return this.combinationRows.map((row, index) => {
      const name = this.presets.find((preset) => preset.id === row.presetId)?.name ?? 'Select preset';
      return index === 0 ? `(${name})` : `${row.operator?.toUpperCase() ?? 'AND'} (${name})`;
    }).join(' ');
  }

  get combinationValidation(): { isValid: boolean; message: string } {
    if (this.combinationRows.length < 2 || this.combinationRows.length > this.combinationLimit) {
      return { isValid: false, message: `Choose between 2 and ${this.combinationLimit} presets.` };
    }

    const ids = this.combinationRows.map((row) => row.presetId);
    if (ids.some((id) => id === null)) {
      return { isValid: false, message: 'Choose a preset in every row.' };
    }
    if (new Set(ids).size !== ids.length) {
      return { isValid: false, message: 'Each preset can appear only once.' };
    }
    if (this.combinationRows[0].operator !== null || this.combinationRows.slice(1).some((row) => !row.operator)) {
      return { isValid: false, message: 'Choose AND or OR between every preset.' };
    }

    const selected = ids.map((id) => this.presets.find((preset) => preset.id === id));
    if (selected.some((preset) => !preset)) {
      return { isValid: false, message: 'One or more selected presets are no longer available.' };
    }
    const criterionCount = selected.reduce((total, preset) => total + preset!.criteria.length, 0);
    const groupCount = selected.reduce((total, preset) => total + preset!.criteria.reduce(
      (presetTotal, criterion) => presetTotal + (criterion.openGroupCount ?? 0),
      1,
    ), 0);
    if (criterionCount > this.criterionLimit || groupCount > this.groupLimit) {
      return {
        isValid: false,
        message: `Combined presets must stay within ${this.criterionLimit} criteria and ${this.groupLimit} groups.`,
      };
    }

    return { isValid: true, message: '' };
  }

  get criteria(): ManualCheckCriterionNode[] {
    return this.collectCriteria(this.expressionRoot);
  }

  get canStart(): boolean {
    return this.selectedPresetId !== null && !this.dirty && this.isDraftValid;
  }

  get isListingLimitValid(): boolean {
    return this.isValidListingCount(this.listingLimit);
  }

  get isCooldownValid(): boolean {
    if (!this.customCooldown) {
      return true;
    }

    return this.isCooldownPartValid(this.cooldownMinutes)
      && this.isCooldownPartValid(this.cooldownSeconds);
  }

  get primaryActionLabel(): string {
    if (!this.adminSetup) return 'Start check';
    if (this.data.queueBuilder) return 'Use block';
    if (this.presetMode === 'Combination') return 'Start combined check';
    return this.dirty ? 'Start with changes' : 'Start check';
  }

  get isPriceRangeValid(): boolean {
    if (this.priceRangeMode === 'Any') {
      return true;
    }

    if (this.priceRangeMode === 'Above') {
      return this.isEuroAmountValid(this.minimumPriceEuros);
    }

    if (this.priceRangeMode === 'Below') {
      return this.isEuroAmountValid(this.maximumPriceEuros);
    }

    return this.isEuroAmountValid(this.minimumPriceEuros)
      && this.isEuroAmountValid(this.maximumPriceEuros)
      && this.minimumPriceEuros! <= this.maximumPriceEuros!;
  }

  setPresetMode(mode: ManualCheckPresetMode): void {
    if (mode === this.presetMode) return;
    if (this.hasCheckConfiguration && (this.presetMode === 'Single' ? this.dirty : this.combinationDirty)
      && !confirm('Discard your unsaved changes?')) return;
    this.loadedCombination = null;
    this.memberLimitDraft = undefined;
    this.combinationName = '';
    if (mode === 'Combination') {
      if (this.presets.length < 2 && !this.savedCombinations.length) return;
      this.presetMode = 'Combination';
      this.templateMode = 'PresetCombination';
      const first = this.presets.find((preset) => preset.id === this.selectedPresetId) ?? this.assignedPresets[0];
      const second = this.assignedPresets.find((preset) => preset.id !== first?.id);
      this.combinationRows = [
        { presetId: first?.id ?? null, operator: null },
        { presetId: second?.id ?? null, operator: 'And' },
      ];
      if (first) this.applyCombinationSettings(first);
      this.hasCheckConfiguration = true;
      this.combinationDirty = false;
      this.dirty = false;
    } else {
      this.presetMode = 'Single';
      this.combinationRows = [];
      this.templateMode = this.data.queueBuilder && this.selectedPresetId === null
        ? 'PrivateTemplate'
        : 'SavedPreset';
      if (this.selectedPresetId !== null) this.selectPreset(this.selectedPresetId);
      else this.newPreset();
    }
    this.errorMessage = '';
    this.successMessage = '';
    this.cdr.markForCheck();
  }

  addCombinationRow(): void {
    this.memberLimitDraft = undefined;
    if (this.combinationRows.length >= this.combinationLimit) return;
    const selectedIds = new Set(this.combinationRows.map((row) => row.presetId));
    if (!this.adminSetup) {
      const next = this.presets.find((preset) => !selectedIds.has(preset.id));
      this.combinationRows = [...this.combinationRows, {
        presetId: next?.id ?? null, operator: this.matchMode === 'Mixed' ? 'And' : this.matchMode,
      }];
      return;
    }
    const next = this.assignedPresets.find((preset) => !selectedIds.has(preset.id));
    this.combinationRows = [...this.combinationRows, { presetId: next?.id ?? null, operator: 'And' }];
    this.combinationChanged();
  }

  removeCombinationRow(index: number): void {
    this.memberLimitDraft = undefined;
    if (this.combinationRows.length <= (this.adminSetup ? 2 : 1)) return;
    this.combinationRows = this.combinationRows.filter((_, rowIndex) => rowIndex !== index);
    this.normalizeCombinationOperators();
    if (!this.adminSetup) {
      this.errorMessage = '';
      this.successMessage = '';
      return;
    }
    this.combinationChanged();
  }

  moveCombinationRow(index: number, direction: -1 | 1): void {
    const target = index + direction;
    if (target < 0 || target >= this.combinationRows.length) return;
    const rows = [...this.combinationRows];
    if (!this.adminSetup) {
      const current = rows[index].presetId;
      rows[index] = { ...rows[index], presetId: rows[target].presetId };
      rows[target] = { ...rows[target], presetId: current };
      this.combinationRows = rows;
      return;
    }
    [rows[index], rows[target]] = [rows[target], rows[index]];
    this.combinationRows = rows;
    this.normalizeCombinationOperators();
    this.combinationChanged();
  }

  combinationChanged(): void {
    this.templateMode = 'PresetCombination';
    this.combinationDirty = true;
    this.dirty = true;
    this.errorMessage = '';
    this.successMessage = '';
  }

  selectPresetFromUi(id: number | null): void {
    if (id !== this.selectedPresetId && this.hasCheckConfiguration && this.dirty && !confirm('Discard your unsaved changes?')) return;
    this.selectPreset(id);
  }

  createNewFromUi(): void {
    if (this.hasCheckConfiguration && this.dirty && !confirm('Discard your unsaved changes?')) return;
    this.newPreset();
  }

  selectPreset(id: number | null): void {
    if (id === null) {
      this.newPreset();
      return;
    }

    const preset = this.presets.find((x) => x.id === id);
    if (!preset) {
      return;
    }

    this.selectedPresetId = preset.id;
    this.presetMode = 'Single';
    if (this.data.queueBuilder) this.templateMode = 'SavedPreset';
    this.itemGroupId = preset.itemGroupId;
    this.selectedPresetGameUrlIds = new Set(preset.gameUrlIds);
    this.name = preset.name;
    this.listingLimit = this.data.queueBuilder || this.data.managePresets
      ? preset.listingLimit : preset.preferredListingLimit ?? preset.listingLimit;
    this.applyPriceRange(preset.priceRange);
    this.customCooldown = preset.cooldownMinutes !== null && preset.cooldownSeconds !== null;
    this.cooldownMinutes = preset.cooldownMinutes ?? 0;
    this.cooldownSeconds = preset.cooldownSeconds ?? 0;
    this.expressionRoot = parseManualCheckExpression(preset.criteria).root;
    this.dirty = false;
    this.contentDirty = false;
    this.combinationDirty = false;
    this.hasCheckConfiguration = true;
    this.detailsExpanded.set(false);
    this.showGroupCreation.set(false);
    this.errorMessage = '';
    this.successMessage = '';
    this.cdr.markForCheck();
  }

  newPreset(): void {
    this.presetMode = 'Single';
    this.selectedPresetId = null;
    if (this.data.queueBuilder) this.templateMode = 'PrivateTemplate';
    this.itemGroupId = null;
    this.selectedPresetGameUrlIds = new Set(
      this.selectedGameUrlId === null ? [] : [this.selectedGameUrlId],
    );
    this.name = this.data.managePresets || this.data.queueBuilder ? '' : 'One-off check';
    this.listingLimit = 10;
    this.applyPriceRange(null);
    this.customCooldown = false;
    this.cooldownMinutes = 0;
    this.cooldownSeconds = 0;
    this.expressionRoot = this.createEmptyExpression();
    this.dirty = true;
    this.contentDirty = true;
    this.combinationDirty = false;
    this.hasCheckConfiguration = true;
    this.detailsExpanded.set(true);
    this.showGroupCreation.set(false);
    this.errorMessage = '';
    this.successMessage = '';
    this.cdr.markForCheck();
  }

  markDirty(): void {
    this.hasCheckConfiguration = true;
    if (this.presetMode === 'Combination') this.combinationDirty = true;
    if (this.data.queueBuilder && this.templateMode === 'SavedPreset') {
      this.templateMode = 'PrivateTemplate';
    }
    this.dirty = true;
    this.contentDirty = true;
    this.errorMessage = '';
    this.successMessage = '';
  }

  setPresetGameUrlAssigned(gameUrlId: number, assigned: boolean): void {
    if (assigned) {
      this.selectedPresetGameUrlIds.add(gameUrlId);
    } else {
      this.selectedPresetGameUrlIds.delete(gameUrlId);
    }
    this.markMetadataDirty();
  }

  markMetadataDirty(): void {
    this.dirty = true;
    this.errorMessage = '';
    this.successMessage = '';
  }

  priceRangeChanged(): void {
    this.markDirty();
  }

  createItemGroup(): void {
    const name = this.newItemGroupName.trim();
    if (!name || name.length > 255 || this.creatingItemGroup || this.busy) {
      return;
    }

    this.creatingItemGroup = true;
    this.errorMessage = '';
    this.successMessage = '';
    this.itemGroupService.create({ gameId: this.selectedGameId!, name })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
        this.creatingItemGroup = false;
        this.cdr.markForCheck();
      }))
      .subscribe({
        next: (created) => {
          this.itemGroups = [...this.itemGroups, created].sort((left, right) =>
            left.name.localeCompare(right.name) || left.id - right.id);
          this.itemGroupId = created.id;
          this.newItemGroupName = '';
          this.showGroupCreation.set(false);
          this.markDirty();
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.errorMessage = this.getError(error, 'Unable to create the group.');
          this.cdr.markForCheck();
        },
      });
  }

  setListingLimit(listingLimit: number | null): void {
    this.listingLimit = listingLimit;
    if (this.data.queueBuilder || this.data.managePresets || !this.selectedPresetId) {
      this.markDirty();
    } else {
      this.dirty = true;
    }
  }

  setCustomCooldown(enabled: boolean): void {
    this.customCooldown = enabled;
    this.markDirty();
  }

  addCriterion(): void {
    if (this.criteria.length < this.criterionLimit) {
      this.expressionRoot.children.push(this.emptyCriterion(false));
      normalizeManualCheckExpressionOperators(
        this.expressionRoot,
        this.defaultOperatorId,
        new Set(this.conditionOperators.map((operator) => operator.id)),
      );
      this.markDirty();
    }
  }

  removeCriterion(index: number): void {
    const criterion = this.criteria[index];
    const location = criterion ? this.findCriterion(this.expressionRoot, criterion.id) : null;
    if (this.criteria.length > 1 && location) {
      location.parent.children.splice(location.index, 1);
      normalizeManualCheckExpressionOperators(
        this.expressionRoot,
        this.defaultOperatorId,
        new Set(this.conditionOperators.map((operator) => operator.id)),
      );
      this.markDirty();
    }
  }

  savePreset(saveGlobal = false): void {
    if ((!saveGlobal && !this.canSavePreset) || this.busy || this.creatingItemGroup
      || (saveGlobal && (!this.adminSetup || !this.isDraftValid || (this.selectedPresetId !== null && !this.canManageGlobalPreset)))) {
      return;
    }

    this.busy = true;
    this.errorMessage = '';
    this.successMessage = '';
    const input = this.toWriteModel();
    if (this.isSelectedPresetReadOnly && !saveGlobal) {
      const accessibleUrlIds = new Set(this.presetAssignmentGameUrls.map((url) => url.id));
      input.gameUrlIds = input.gameUrlIds.filter((id) => accessibleUrlIds.has(id));
      if (this.selectedGameUrlId !== null && accessibleUrlIds.has(this.selectedGameUrlId)
        && !input.gameUrlIds.includes(this.selectedGameUrlId)) {
        input.gameUrlIds.push(this.selectedGameUrlId);
      }
    }
    const request = saveGlobal
      ? this.selectedPresetId === null
        ? this.manualCheckService.createGlobalPreset(input)
        : this.manualCheckService.updateGlobalPreset(this.selectedPresetId, input)
      : this.selectedPresetId === null || this.isSelectedPresetReadOnly
      ? this.manualCheckService.createPreset(input)
      : this.manualCheckService.updatePreset(this.selectedPresetId, input);

    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.busy = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: (saved) => {
        const index = this.presets.findIndex((x) => x.id === saved.id);
        if (index >= 0) {
          this.presets = this.presets.map((preset) => preset.id === saved.id ? saved : preset);
        } else {
          this.presets = [...this.presets, saved];
        }
        this.resetListAssignments();
        if (this.data.managePresets && saveGlobal) {
          this.dialogRef.close();
          return;
        }
        this.selectedPresetId = saved.id;
        this.selectPreset(saved.id);
        this.successMessage = `Preset “${saved.name}” saved.`;
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.errorMessage = this.getError(error, 'Unable to save the preset.');
        this.cdr.markForCheck();
      },
    });
  }

  deletePreset(): void {
    const id = this.selectedPresetId;
    if (id === null || (this.isSelectedPresetReadOnly && !this.canManageGlobalPreset) || this.busy || this.creatingItemGroup
      || !confirm(`Delete ${this.canManageGlobalPreset ? 'global preset for everyone' : 'preset'} “${this.name}”? Historical runs will be retained.`)) {
      return;
    }

    this.busy = true;
    const request = this.canManageGlobalPreset
      ? this.manualCheckService.deleteGlobalPreset(id)
      : this.manualCheckService.deletePreset(id);
    request
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
        this.busy = false;
        this.cdr.markForCheck();
      }))
      .subscribe({
        next: () => {
          this.presets = this.presets.filter((x) => x.id !== id);
          this.newPreset();
          this.successMessage = 'Preset deleted.';
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.errorMessage = this.getError(error, 'Unable to delete the preset.');
          this.cdr.markForCheck();
        },
      });
  }

  cloneSelectedPreset(): void {
    const preset = this.selectedPreset;
    if (!preset?.canClone || this.busy) return;

    this.busy = true;
    this.errorMessage = '';
    this.successMessage = '';
    this.manualCheckService.clonePreset(preset.id)
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
        this.busy = false;
        this.cdr.markForCheck();
      }))
      .subscribe({
        next: (clone) => {
          this.presets = [...this.presets.filter((item) => item.id !== clone.id), clone];
          this.selectPreset(clone.id);
          this.successMessage = `Preset “${clone.name}” cloned to your presets.`;
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.errorMessage = this.getError(error, 'Unable to clone the preset.');
          this.cdr.markForCheck();
        },
      });
  }

  startOrSave(): void {
    if (!this.adminSetup) {
      this.startUserCheck();
      return;
    }
    if (!this.hasCheckConfiguration || this.busy || this.creatingItemGroup) return;
    if (!this.isDraftValid || !this.isQueueSelectionValid) {
      this.detailsExpanded.set(true);
      this.errorMessage = 'Complete the check settings before starting.';
      return;
    }

    if (this.data.queueBuilder) {
      this.closeForQueue();
      return;
    }

    if (this.presetMode === 'Combination') {
      this.closeForStart(null, this.toPresetCombination(), null);
      return;
    }

    this.closeForStart(this.contentDirty ? null : this.selectedPresetId, null,
      this.contentDirty ? this.toPrivateTemplate() : null);
  }

  private closeForStart(
    presetId: number | null,
    presetCombination: ManualCheckPresetCombinationWrite | null,
    privateTemplate: AutomaticQueuePrivateTemplate | null,
  ): void {
    this.dialogRef.close({ mode: 'run', presetId, presetCombination, privateTemplate,
      ...(!this.adminSetup && this.memberLimit != null ? { listingLimit: this.memberLimit } : {}),
      ...(this.adminSetup && presetId && this.listingLimit !== this.selectedPreset?.listingLimit
        ? { listingLimit: this.listingLimit! } : {}),
      ...(presetCombination && this.unchangedCombination?.id ? { savedCombinationId: this.unchangedCombination.id } : {}),
      ...(this.data.runSelection === null && this.productSelectionMode === 'favorites' ? { favoritesOnly: true } : {}),
      ...(this.data.runSelection !== undefined
        ? { productIds: this.data.runSelection ?? (this.productSelectionMode === 'selected' ? [...this.selectedProductIds] : null) }
        : {}),
      sourcePresetId: this.selectedPresetId, bypassCache: this.currentUser()?.isAdmin === true && this.bypassCache });
  }

  private toPrivateTemplate(): AutomaticQueuePrivateTemplate {
    const write = this.toWriteModel();
    return { name: write.name, listingLimit: write.listingLimit, priceRange: write.priceRange,
      cooldownMinutes: write.cooldownMinutes, cooldownSeconds: write.cooldownSeconds,
      criteria: write.criteria };
  }

  private toWriteModel(): ManualCheckPresetWrite {
    return {
      gameId: this.selectedGameId!,
      isActive: this.selectedPreset?.isActive ?? true,
      gameUrlIds: [...this.selectedPresetGameUrlIds].sort((left, right) => left - right),
      itemGroupId: this.itemGroupId,
      name: this.name.trim(),
      listingLimit: this.listingLimit!,
      priceRange: this.toPriceRange(),
      cooldownMinutes: this.customCooldown ? this.cooldownMinutes! : null,
      cooldownSeconds: this.customCooldown ? this.cooldownSeconds! : null,
      criteria: flattenManualCheckExpression(this.expressionRoot).map((criterion) => ({
        ...criterion,
        nameContains: criterion.nameContains?.trim() || null,
        valueContains: criterion.valueContains?.trim() || null,
      })),
    };
  }

  queueGameChanged(): void {
    const first = this.eligibleGameUrls[0];
    this.selectedGameUrlId = first?.id ?? null;
    this.selectedProductIds.clear();
    this.productSelectionMode = 'all';
    this.queueGameUrlChanged();
  }

  queueGameUrlChanged(): void {
    const gameUrlId = this.selectedGameUrlId;
    this.products = [];
    this.selectedProductIds.clear();
    if (gameUrlId === null) {
      this.listChanged.next();
      this.cdr.markForCheck();
      return;
    }
    this.loadPresets();
    this.gameUrlProductService.existsByGameUrl(gameUrlId).pipe(
      takeUntil(this.listChanged),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: (products) => {
        this.products = products.filter((x) => x.isActive === true);
        const requested = this.data.initialBlock?.gameUrlId === gameUrlId
          ? this.data.initialBlock.productIds
          : null;
        this.productSelectionMode = requested === null ? 'all' : 'selected';
        this.selectedProductIds = new Set(requested ?? []);
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.errorMessage = this.getError(error, 'Unable to load products for this Product List.');
        this.cdr.markForCheck();
      },
    });
  }

  setProductSelected(productId: number, selected: boolean): void {
    if (selected) this.selectedProductIds.add(productId);
    else this.selectedProductIds.delete(productId);
  }

  private loadQueueBuilder(): void {
    this.loading = true;
    forkJoin({
      games: this.gameService.getAll(),
      gameUrls: this.gameUrlService.getAll(),
    }).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.cdr.markForCheck())).subscribe({
      next: ({ games, gameUrls }) => {
        this.games = games.filter((x) => x.isActive === true);
        this.gameUrls = gameUrls;
        this.selectedGameId = this.data.initialBlock?.gameId ?? this.games[0]?.id ?? null;
        const preferredUrl = this.eligibleGameUrls.find((x) => x.id === this.data.initialBlock?.gameUrlId)
          ?? this.eligibleGameUrls[0];
        this.selectedGameUrlId = preferredUrl?.id ?? null;
        this.bypassCache = this.data.initialBlock?.bypassCache ?? false;
        this.loadPresets();
        this.queueGameUrlChanged();
      },
      error: (error) => {
        this.loading = false;
        this.loadError = true;
        this.errorMessage = this.getError(error, 'Unable to load games and Product Lists.');
        this.cdr.markForCheck();
      },
    });
  }

  private applyPrivateTemplate(block: AutomaticQueueBlock): void {
    const template = block.privateTemplate;
    if (!template) {
      this.newPreset();
      return;
    }
    this.templateMode = 'PrivateTemplate';
    this.selectedPresetId = null;
    this.name = template.name;
    this.listingLimit = template.listingLimit;
    this.applyPriceRange(template.priceRange);
    this.customCooldown = template.cooldownMinutes !== null && template.cooldownSeconds !== null;
    this.cooldownMinutes = template.cooldownMinutes ?? 0;
    this.cooldownSeconds = template.cooldownSeconds ?? 0;
    this.expressionRoot = parseManualCheckExpression(template.criteria).root;
    this.bypassCache = block.bypassCache;
    this.dirty = true;
    this.contentDirty = true;
    this.hasCheckConfiguration = true;
    this.detailsExpanded.set(true);
  }

  private applyPresetCombination(block: AutomaticQueueBlock): void {
    const combination = block.presetCombination;
    if (!combination) {
      this.newPreset();
      return;
    }

    this.presetMode = 'Combination';
    this.templateMode = 'PresetCombination';
    this.selectedPresetId = null;
    this.combinationRows = combination.terms.map((term, index) => ({
      presetId: term.presetId,
      operator: index === 0 ? null : term.operator ?? 'And',
    }));
    this.listingLimit = combination.listingLimit;
    this.applyPriceRange(combination.priceRange);
    this.customCooldown = combination.cooldownMinutes !== null && combination.cooldownSeconds !== null;
    this.cooldownMinutes = combination.cooldownMinutes ?? 0;
    this.cooldownSeconds = combination.cooldownSeconds ?? 0;
    this.bypassCache = block.bypassCache;
    this.dirty = false;
    this.hasCheckConfiguration = true;
    this.combinationDirty = false;
    this.detailsExpanded.set(false);
  }

  private closeForQueue(): void {
    if (!this.isQueueSelectionValid || this.selectedGameUrlId === null) return;
    const write = this.presetMode === 'Single' ? this.toWriteModel() : null;
    this.dialogRef.close({
      mode: 'queue',
      block: {
        key: this.data.initialBlock?.key ?? crypto.randomUUID(),
        type: 'ManualCheck',
        delaySeconds: null,
        gameUrlId: this.selectedGameUrlId,
        gameId: this.selectedGameId,
        gameName: this.selectedGameName,
        gameUrlName: this.selectedGameUrlName,
        templateMode: this.presetMode === 'Single' && this.contentDirty ? 'PrivateTemplate' : this.templateMode,
        presetId: this.presetMode === 'Single' && !this.contentDirty ? this.selectedPresetId : null,
        presetCombination: this.templateMode === 'PresetCombination' ? this.toPresetCombination() : null,
        presetName: this.templateMode === 'SavedPreset'
          ? this.presets.find((preset) => preset.id === this.selectedPresetId)?.name ?? null
          : this.templateMode === 'PresetCombination' ? this.combinationPreview : null,
        privateTemplate: this.presetMode === 'Single' && this.contentDirty ? {
          name: write!.name,
          listingLimit: write!.listingLimit,
          priceRange: write!.priceRange,
          cooldownMinutes: write!.cooldownMinutes,
          cooldownSeconds: write!.cooldownSeconds,
          criteria: write!.criteria,
        } : null,
        bypassCache: this.bypassCache,
        productIds: this.productSelectionMode === 'all'
          ? null
          : this.products.filter((x) => this.selectedProductIds.has(x.productId)).map((x) => x.productId),
      },
    });
  }

  private combinationTerms(): ManualCheckPresetCombinationWrite['terms'] {
    return this.combinationRows.map((row, index) => ({
      presetId: row.presetId!,
      operator: index === 0 ? null : row.operator,
    }));
  }

  private toPresetCombination(): ManualCheckPresetCombinationWrite {
    return {
      listingLimit: this.listingLimit!,
      priceRange: this.toPriceRange(),
      cooldownMinutes: this.customCooldown ? this.cooldownMinutes! : null,
      cooldownSeconds: this.customCooldown ? this.cooldownSeconds! : null,
      terms: this.combinationTerms(),
    };
  }

  private applyCombinationSettings(preset: ManualCheckPreset): void {
    this.listingLimit = this.data.queueBuilder ? preset.listingLimit : 10;
    this.applyPriceRange(preset.priceRange);
    this.customCooldown = preset.cooldownMinutes !== null && preset.cooldownSeconds !== null;
    this.cooldownMinutes = preset.cooldownMinutes ?? 0;
    this.cooldownSeconds = preset.cooldownSeconds ?? 0;
  }

  private toPriceRange(): ManualCheckPriceRange | null {
    if (this.priceRangeMode === 'Any') {
      return null;
    }

    return {
      mode: this.priceRangeMode,
      minimumPriceMinorUnits: this.priceRangeMode === 'Above' || this.priceRangeMode === 'Between'
        ? Math.round(this.minimumPriceEuros! * 100)
        : null,
      maximumPriceMinorUnits: this.priceRangeMode === 'Below' || this.priceRangeMode === 'Between'
        ? Math.round(this.maximumPriceEuros! * 100)
        : null,
    };
  }

  private applyPriceRange(priceRange: ManualCheckPriceRange | null | undefined): void {
    this.priceRangeMode = priceRange?.mode ?? 'Any';
    this.minimumPriceEuros = priceRange?.minimumPriceMinorUnits == null
      ? null
      : priceRange.minimumPriceMinorUnits / 100;
    this.maximumPriceEuros = priceRange?.maximumPriceMinorUnits == null
      ? null
      : priceRange.maximumPriceMinorUnits / 100;
  }

  private isEuroAmountValid(value: number | null): boolean {
    return value !== null
      && Number.isFinite(value)
      && value >= 0
      && Math.abs(value * 100 - Math.round(value * 100)) < Number.EPSILON * 100;
  }

  private normalizeCombinationOperators(): void {
    this.combinationRows = this.combinationRows.map((row, index) => ({
      ...row,
      operator: index === 0 ? null : row.operator ?? 'And',
    }));
  }

  private emptyCriterion(first = true): ManualCheckCriterionNode {
    return createManualCheckCriterionNode(first ? null : this.defaultOperatorId);
  }

  private createEmptyExpression(): ManualCheckGroupNode {
    const root = createManualCheckGroupNode(null, true);
    root.children.push(createManualCheckCriterionNode());
    return root;
  }

  private get defaultOperatorId(): number | null {
    return this.conditionOperators.find((operator) => operator.name.toUpperCase() === 'AND')?.id
      ?? this.conditionOperators[0]?.id
      ?? null;
  }

  private collectCriteria(group: ManualCheckGroupNode): ManualCheckCriterionNode[] {
    return group.children.flatMap((child) =>
      child.kind === 'criterion' ? [child] : this.collectCriteria(child));
  }

  private findCriterion(
    group: ManualCheckGroupNode,
    criterionId: string,
  ): { parent: ManualCheckGroupNode; index: number } | null {
    for (const [index, child] of group.children.entries()) {
      if (child.kind === 'criterion' && child.id === criterionId) {
        return { parent: group, index };
      }
      if (child.kind === 'group') {
        const nested = this.findCriterion(child, criterionId);
        if (nested) {
          return nested;
        }
      }
    }
    return null;
  }

  private isCooldownPartValid(value: number | null): boolean {
    return value !== null && Number.isInteger(value) && value >= 0 && value <= 59;
  }

  private getError(error: unknown, fallback: string): string {
    if (error instanceof TimeoutError) {
      return 'Preset loading took too long. Check the API connection and try again.';
    }
    if (error instanceof HttpErrorResponse) {
      const detail = error.error?.detail ?? error.error?.message;
      if (error.status === 429) {
        const retryAfter = error.headers.get('Retry-After');
        return detail ?? (retryAfter
          ? `Too many requests. Try again in ${retryAfter} seconds.`
          : 'Too many requests. Wait briefly and try again.');
      }
      return detail ?? fallback;
    }
    return error instanceof Error ? error.message : fallback;
  }
}
