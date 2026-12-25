import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';

import {
  ManualCheckAssetCheck,
  ManualCheckAssetMatch,
  ManualCheckCriterion,
  ManualCheckDescriptionMatch,
  ManualCheckProductResult,
  ManualCheckProductTrace,
} from '../../models';

export interface ManualCheckMatchesDialogData {
  productName: string;
  match: ManualCheckProductResult | null;
  criteria: ManualCheckCriterion[];
  trace: ManualCheckProductTrace | null;
  isAdmin: boolean;
}

type ListingFilter = 'All' | 'Matches' | 'Unmatched';

@Component({
  selector: 'steam-manual-check-matches-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title>Listing Results · {{ data.productName }}</h2>
    <mat-dialog-content class="matches-dialog">
      <div class="filters" role="group" aria-label="Filter listings">
        @for (option of filters; track option.label) {
          <button mat-stroked-button type="button" [attr.aria-pressed]="filter() === option.label"
            (click)="filter.set(option.label)">{{ option.label }} ({{ option.count }})</button>
        }
        @if (data.trace?.lowestCheckedPriceMinorUnits != null) {
          <span>Cheapest checked: {{ formatPrice(data.trace!.lowestCheckedPriceMinorUnits, data.trace!.priceCurrencyCode) }}</span>
        }
      </div>

      @if (listings.length && !data.trace?.checkedAssets?.length) {
        <p>Only matches were saved for this check.</p>
      }
      @for (asset of visibleListings(); track asset) {
        <details>
          <summary>
            <strong>{{ asset.marketName || data.productName || 'Unnamed listing' }}</strong>
            <b>{{ formatPrice(asset.priceMinorUnits, asset.priceCurrencyCode) }}</b>
            <span [class.match]="asset.matched">{{ asset.matched ? 'Match' : 'Unmatched' }}</span>
            <small>{{ asset.reason }}</small>
          </summary>
          @if (asset.priceRangeMatched != null) {
            <p>{{ asset.priceRangeMatched ? 'Price in range' : 'Price outside range' }}</p>
          }
          @if (data.isAdmin && asset.assetId) {
            <small>App / context / asset: {{ asset.appId }} / {{ asset.contextId }} / {{ asset.assetId }} ·
              Class / instance: {{ asset.classId }} / {{ asset.instanceId }}</small>
          }
          <dl>
            @for (attribute of asset.descriptions; track $index) {
              <div>
                <dt>{{ attribute.name || 'Attribute' }}</dt>
                <dd>{{ attribute.value }}</dd>
                @if (isEvidence(attribute)) {
                  <small>Matches a rule</small>
                  @if (data.isAdmin) {
                    @for (index of attribute.matchedCriterionIndexes; track $index) {
                      <small>{{ criterionLabel(index) }}</small>
                    }
                  }
                }
              </div>
            } @empty {
              <p>No attributes were saved for this listing.</p>
            }
          </dl>
        </details>
      } @empty {
        <p role="status">{{ listings.length ? 'No listings for this filter.' : 'No listing details are available for this check.' }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-flat-button type="button" (click)="dialogRef.close()">Close</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .matches-dialog { min-width: min(42rem, 88vw); color: #334155; overflow-wrap: anywhere; }
    .filters, summary { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .filters { margin-bottom: 1rem; }
    .filters span { margin-left: auto; font-size: .85rem; }
    .filters [aria-pressed="true"] { background: #dbeafe; color: #1e40af; }
    details { margin-bottom: .5rem; border: 1px solid #cbd5e1; border-radius: .5rem; padding: .75rem; }
    summary { cursor: pointer; }
    summary::before { content: '▸'; }
    details[open] summary::before { content: '▾'; }
    summary strong { flex: 1 1 12rem; }
    summary span { background: #f1f5f9; border-radius: 1rem; padding: .15rem .6rem; font-size: .8rem; }
    summary .match { background: #dcfce7; color: #166534; }
    summary small { flex-basis: 100%; }
    dl { margin: .5rem 0 0; }
    dl div { border-top: 1px solid #e2e8f0; padding: .35rem 0; }
    dt { font-weight: 600; }
    dd { margin: 0; }
    dl small { display: block; color: #1e40af; }
    @media (max-width: 600px) { .matches-dialog { min-width: 0; } }
  `],
})
export class ManualCheckMatchesDialogComponent {
  readonly data = inject<ManualCheckMatchesDialogData>(MAT_DIALOG_DATA);
  readonly dialogRef = inject<MatDialogRef<ManualCheckMatchesDialogComponent>>(MatDialogRef);

  readonly listings = this.collectListings().map(asset => ({ ...asset, reason: this.reason(asset) }));
  readonly matches = this.listings.filter(asset => asset.matched);
  readonly unmatched = this.listings.filter(asset => !asset.matched);
  readonly filters = [
    { label: 'All', count: this.listings.length },
    { label: 'Matches', count: this.matches.length },
    { label: 'Unmatched', count: this.unmatched.length },
  ] as const;
  readonly filter = signal<ListingFilter>('All');
  readonly visibleListings = computed(() => {
    switch (this.filter()) {
      case 'Matches': return this.matches;
      case 'Unmatched': return this.unmatched;
      case 'All': return this.listings;
    }
  });

  private collectListings(): ManualCheckAssetCheck[] {
    const checked = this.data.trace?.checkedAssets ?? [];
    const matches = checked.filter(asset => asset.matched);
    const unmatched = checked.filter(asset => !asset.matched);

    // Older runs may have saved only some checks. Consume each overlapping match once,
    // including equally priced copies whose Steam IDs were removed by the API.
    const remaining = [...matches];
    for (const asset of this.data.match?.matchedAssets ?? []) {
      const index = remaining.findIndex(item => asset.assetId && item.assetId
        ? item.assetId === asset.assetId && item.appId === asset.appId && item.contextId === asset.contextId
        : item.marketName === asset.marketName && item.priceMinorUnits === asset.priceMinorUnits);
      if (index >= 0) {
        remaining.splice(index, 1);
      } else {
        matches.push({ ...asset, matched: true });
      }
    }
    return [...matches, ...unmatched];
  }

  isEvidence(attribute: ManualCheckDescriptionMatch): boolean {
    return attribute.matchesRule === true || !!attribute.matchedCriterionIndexes?.length;
  }

  private reason(asset: ManualCheckAssetCheck): string {
    const evidence = asset.descriptions?.find(attribute => this.isEvidence(attribute));
    const label = [evidence?.name, evidence?.value].filter(Boolean).join(': ');
    if (label) {
      return asset.matched ? `Matched on ${label}` : `${label} matched a rule, but the full check failed.`;
    }
    if (asset.priceRangeMatched === false) return 'Price outside range';
    if (asset.priceRangeMatched === true) return 'Price in range';
    return 'Reason unavailable';
  }

  criterionLabel(index: number): string {
    const rule = this.data.criteria[index];
    const parts = [rule?.nameContains, rule?.valueContains].filter(Boolean);
    return `Criterion ${index + 1}${parts.length ? ': ' + parts.join(' · ') : ''}`;
  }

  formatPrice(price: number | null | undefined, currency: string | null | undefined): string {
    if (price == null) return 'Price unavailable';
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'EUR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(price / 100);
  }
}
