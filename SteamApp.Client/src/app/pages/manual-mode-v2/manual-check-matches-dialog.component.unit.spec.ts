import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';

import { ManualCheckMatchesDialogComponent, ManualCheckMatchesDialogData } from './manual-check-matches-dialog.component';

describe('ManualCheckMatchesDialogComponent', () => {
  let fixture: ComponentFixture<ManualCheckMatchesDialogComponent>;

  const data: ManualCheckMatchesDialogData = {
    isAdmin: false,
    productName: 'Matched Item',
    match: {
      productId: 5,
      productName: 'Matched Item',
      gameUrlId: 2,
      gameUrlName: 'Market',
      fullUrl: '',
      tags: [],
      rating: null,
      matchedAssets: [1, 2, 3].map((index) => ({
        appId: '440',
        contextId: '2',
        assetId: `asset-${index}`,
        classId: `class-${index}`,
        instanceId: '0',
        marketName: `Match ${index}`,
        iconUrl: '',
        priceMinorUnits: index * 100,
        priceCurrencyCode: 'EUR',
        priceRangeMatched: null,
        descriptions: [{
          name: 'attribute',
          value: 'Mean Green',
          color: '',
          matchedCriterionIndexes: [0],
        }],
      })),
    },
    criteria: [{ conditionOperatorId: null, nameContains: 'attribute', valueContains: 'Mean Green' }],
    trace: {
      productId: 5,
      productName: 'Matched Item',
      fullUrl: '',
      matchEvaluated: true,
      matched: true,
      matchedAssetCount: 3,
      lowestCheckedPriceMinorUnits: 75,
      priceCurrencyCode: 'EUR',
      priceRangeMatched: null,
      checkedAssets: [{
        appId: '440',
        contextId: '2',
        assetId: 'checked-unmatched',
        classId: 'class-unmatched',
        instanceId: '0',
        marketName: 'Unmatched listing',
        iconUrl: '',
        priceMinorUnits: 75,
        priceCurrencyCode: 'EUR',
        priceRangeMatched: true,
        matched: false,
        descriptions: [{
          name: 'Exterior',
          value: 'Factory New',
          color: '',
          matchedCriterionIndexes: [],
        }],
      }],
      steamApiResultJson: null,
      durationMilliseconds: 1,
    },
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ManualCheckMatchesDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useFactory: () => structuredClone(data) },
        { provide: MatDialogRef, useValue: jasmine.createSpyObj('MatDialogRef', ['close']) },
      ],
    }).compileComponents();
    render(data);
  });

  function render(input: ManualCheckMatchesDialogData): void {
    fixture?.destroy();
    Object.assign(TestBed.inject(MAT_DIALOG_DATA), structuredClone(input));
    fixture = TestBed.createComponent(ManualCheckMatchesDialogComponent);
    fixture.detectChanges();
  }

  function rows(): HTMLDetailsElement[] {
    return Array.from(fixture.nativeElement.querySelectorAll('details'));
  }

  it('puts matches first and counts overlapping results only once', () => {
    const overlap = { ...data.match!.matchedAssets[0], matched: true };
    render({ ...data, trace: { ...data.trace!, checkedAssets: [...data.trace!.checkedAssets!, overlap] } });
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('Listing Results · Matched Item');
    expect(text).toContain('All (4)');
    expect(text).toContain('Matches (3)');
    expect(text).toContain('Unmatched (1)');
    expect(text).toContain('Cheapest checked: €0.75');
    expect(rows().map(row => row.querySelector('strong')?.textContent))
      .toEqual(['Match 1', 'Match 2', 'Match 3', 'Unmatched listing']);
    expect(rows()[0].querySelector('summary')?.textContent).toContain('€1.00');
    expect(rows()[0].querySelector('summary')?.textContent).toContain('Matched on attribute: Mean Green');
  });

  it('filters both ways and expands an unmatched row without showing identifiers', () => {
    const buttons = fixture.nativeElement.querySelectorAll('.filters button') as NodeListOf<HTMLButtonElement>;
    buttons[2].click();
    fixture.detectChanges();
    expect(rows().length).toBe(1);
    const row = rows()[0];
    expect(row.open).toBeFalse();
    expect(row.querySelector('summary')?.textContent).toContain('Price in range');
    row.querySelector('summary')!.click();
    expect(row.open).toBeTrue();
    expect(row.textContent).toContain('Exterior');
    expect(row.textContent).toContain('Factory New');
    expect(row.textContent).not.toContain('checked-unmatched');
    buttons[1].click();
    fixture.detectChanges();
    expect(rows().length).toBe(3);
    expect(fixture.nativeElement.textContent).not.toContain('Criterion 1');
    buttons[0].click();
    fixture.detectChanges();
    expect(rows().length).toBe(4);
  });

  it('shows technical identifiers and rule detail only for admins', () => {
    render({ ...data, isAdmin: true });
    expect(rows()[0].textContent).toContain('asset-1');
    expect(rows()[0].textContent).toContain('Criterion 1: attribute · Mean Green');
    expect(rows()[3].textContent).toContain('checked-unmatched');
  });

  it('uses the safe rule flag and preserves same-price copies without Steam IDs', () => {
    const item = data.match!.matchedAssets[0];
    const safe = {
      ...item, assetId: '', descriptions: [{ ...item.descriptions[0], matchesRule: true, matchedCriterionIndexes: [] }],
    };
    render({
      ...data,
      match: { ...data.match!, matchedAssets: [safe, safe] },
      trace: { ...data.trace!, checkedAssets: [{ ...safe, matched: true }, { ...safe, matched: true }] },
    });
    expect(rows().length).toBe(2);
    expect(rows()[0].textContent).toContain('Matched on attribute: Mean Green');
  });

  it('retains historical matches and uses neutral fallbacks for missing details', () => {
    const asset = { ...data.match!.matchedAssets[0], marketName: '', descriptions: [], priceMinorUnits: null };
    render({ ...data, trace: null, match: { ...data.match!, matchedAssets: [asset] } });
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain('Matched Item');
    expect(rows()[0].textContent).toContain('Reason unavailable');
    expect(rows()[0].textContent).toContain('Price unavailable');
    expect(rows()[0].textContent).toContain('No attributes');
    expect(fixture.nativeElement.textContent).toContain('Only matches were saved');
  });

  it('handles missing and empty results', () => {
    for (const trace of [null, { ...data.trace!, checkedAssets: [] }]) {
      render({ ...data, match: null, trace });
      expect(rows().length).toBe(0);
      expect(fixture.nativeElement.textContent).toContain('All (0)');
      expect(fixture.nativeElement.textContent).toContain('No listing details');
    }
  });
});
