import { ChangeDetectorRef } from '@angular/core';
import { fakeAsync, tick } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import * as XLSX from 'xlsx';

import {
  ExternalLinkDisclosureService,
  GameUrlProductService,
  ManualCheckService,
} from '../../services';
import { GameUrl, GameUrlProduct, ManualCheckRunDetail, ScrapingModeEnum } from '../../models';
import { ManualCheckSetupDialogComponent } from './manual-check-setup-dialog.component';
import { ManualCheckSteamResultDialogComponent } from './manual-check-steam-result-dialog.component';
import { ManualCheckMatchesDialogComponent } from './manual-check-matches-dialog.component';
import { ManualCheckTraceDialogComponent } from './manual-check-trace-dialog.component';
import { AdvancedStockDialogComponent } from './advanced-stock-dialog.component';
import { EditProductDialogComponent } from './edit-product-dialog.component';
import { ManualModeV2 } from './manual-mode-v2';

describe('ManualModeV2 external link disclosure', () => {
  let component: ManualModeV2;
  let disclosure: jasmine.SpyObj<ExternalLinkDisclosureService>;
  let gameUrlProductService: jasmine.SpyObj<GameUrlProductService>;
  let gameUrls: Subject<GameUrl[]>;
  let manualCheckService: jasmine.SpyObj<ManualCheckService>;
  let dialog: { open: jasmine.Spy };
  let cdr: jasmine.SpyObj<ChangeDetectorRef>;

  let isAdmin: boolean;

  beforeEach(() => {
    isAdmin = true;
    const emptyService = {
      getAll: () => of([]),
      existsByGameUrl: () => of([]),
    };

    cdr = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', [
      'markForCheck',
      'detectChanges',
    ]);
    disclosure = jasmine.createSpyObj<ExternalLinkDisclosureService>(
      'ExternalLinkDisclosureService',
      ['openTrustedUrl'],
    );
    gameUrlProductService = jasmine.createSpyObj<GameUrlProductService>(
      'GameUrlProductService',
      ['existsByGameUrl', 'setRating', 'setFavorites', 'bulkUpdate', 'incrementCurrentStock', 'decrementCurrentStock'],
    );
    gameUrlProductService.existsByGameUrl.and.returnValue(of([]));
    gameUrlProductService.bulkUpdate.and.returnValue(of(void 0));
    gameUrlProductService.setFavorites.and.returnValue(of(void 0));
    gameUrls = new Subject<GameUrl[]>();
    manualCheckService = jasmine.createSpyObj<ManualCheckService>('ManualCheckService', [
      'skip',
      'requeue',
      'exclusions',
      'recordOpen',
      'createRun',
      'getRun',
      'cancelRun',
      'pauseRun',
      'continueRun',
      'updateListingLimit',
    ]);
    manualCheckService.exclusions.and.returnValue(of([]));
    dialog = { open: jasmine.createSpy('open') };

    component = new ManualModeV2(
      emptyService as never,
      { getAll: () => gameUrls } as never,
      gameUrlProductService,
      emptyService as never,
      manualCheckService,
      dialog as never,
      cdr,
      disclosure,
      {
        usage: () => ({ unlimited: true }),
        refreshUsage: () => undefined,
      } as never,
      { getCurrentUser: () => ({ isAdmin }) } as never,
    );
  });

  it('keeps the first visible product in view when changing page size', () => {
    component.productsFiltered = Array.from({ length: 111 }, (_, index) => ({ productId: index + 1 } as GameUrlProduct));
    component.pageStart = 75;
    component.changePageSize(50);
    expect(component.pageStart).toBe(50);
    expect(component.pageProducts.length).toBe(50);
    component.changePageSize('All');
    expect(component.pageStart).toBe(0);
    expect(component.pageProducts.length).toBe(111);
  });

  it('skips a pending product once without saving an exclusion', () => {
    const run = runDetail('Running', 0, 0);
    component.automatedRun = run;
    component.automatedRunActive = true;
    const product = { productId: 42, gameUrlId: run.gameUrlId } as GameUrlProduct;
    spyOn(component, 'getAutomatedProductOutcome').and.returnValue('Pending');
    manualCheckService.skip.and.returnValue(of(void 0));

    component.toggleRunSkip(product);
    expect(component.skippedThisRun().has(42)).toBeTrue();
    manualCheckService.requeue.and.returnValue(of(void 0));
    component.toggleRunSkip(product);
    expect(manualCheckService.requeue).toHaveBeenCalledOnceWith(run.id, false, run.gameUrlId, 42);
    expect(component.skippedThisRun().has(42)).toBeFalse();

    expect(manualCheckService.skip).toHaveBeenCalledOnceWith(run.id, false, run.gameUrlId, 42, false);

    expect(component.savedExclusions().size).toBe(0);
    component.clearButtonClicked();
    expect(component.skippedThisRun().size).toBe(0);
  });

  it('includes unrated products by default and uses the exact minimum community average after voting', () => {
    isAdmin = false;
    component.products = [
      { productId: 1, productName: 'First', isActive: true, rating: 1, communityAverage: 8, isFavorite: true },
      { productId: 2, productName: 'Second', isActive: true, rating: 10, communityAverage: null },
      { productId: 3, productName: 'Third', isActive: true, rating: 10, communityAverage: 7.99 },
    ] as GameUrlProduct[];
    component.setAutomatedOutcomeFilter('All');
    expect(component.productsFiltered.length).toBe(3);
    component.searchByRatingFilterControl.setValue(8);
    component.setAutomatedOutcomeFilter('All');
    expect(component.productsFiltered.map((row) => row.productId)).toEqual([1]);
    component.searchByRatingFilterControl.setValue(9);
    gameUrlProductService.setRating.and.returnValue(of({ communityAverage: 9, voteCount: 2, myScore: 8 }));
    component.saveRating(component.products[0], 8);
    expect(gameUrlProductService.setRating).toHaveBeenCalledOnceWith(1, 8);
    expect(component.productsFiltered).toEqual([jasmine.objectContaining({
      communityAverage: 9, voteCount: 2, myScore: 8, isFavorite: true,
    })]);
  });

  it('clears selections that disappear after removing a favorite', () => {
    isAdmin = false;
    component.selectedGameUrl = { id: 2 } as never;
    component.products = [
      { productId: 1, productName: 'First', gameUrlId: 2, isActive: true },
      { productId: 2, productName: 'Second', gameUrlId: 2, isActive: true },
      { productId: 3, productName: 'Third', gameUrlId: 2, isActive: false },
    ] as GameUrlProduct[];
    component.selectedProductIds.add(1);
    component.selectedProductIds.add(2);
    component.saveFavorites(true);
    expect(gameUrlProductService.setFavorites).toHaveBeenCalledOnceWith(2, [1, 2], true);
    component.toggleFavoritesFilter();
    expect(component.eligibleFavorites.length).toBe(2);
    component.saveFavorites(false, component.products[1]);
    expect(component.productsFiltered.map((row) => row.productId)).toEqual([1]);
    expect([...component.selectedProductIds]).toEqual([1]);
  });

  it('blocks catalog edits and raw Steam results for regular users', () => {
    isAdmin = false;
    const product = { productId: 1, gameUrlId: 2 } as GameUrlProduct;
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.selectedProductIds.add(1);
    component.products = [product];
    component.openProductEditor(product);
    component.toggleGameUrlProduct(product);
    component.removeSelectedProductsFromGameUrl();
    expect(dialog.open).not.toHaveBeenCalled();
    expect(gameUrlProductService.bulkUpdate).not.toHaveBeenCalled();
  });

  it('groups URL options by name with alphabetized URLs and Ungrouped last', () => {
    component.gameUrlsFiltered$.next([
      { id: 1, name: 'Zulu', itemGroupId: 10, itemGroupName: 'Priority' },
      { id: 2, name: 'Legacy', itemGroupId: null, itemGroupName: null },
      { id: 3, name: 'Beta', itemGroupId: 11, itemGroupName: 'Category' },
      { id: 4, name: 'Alpha', itemGroupId: 10, itemGroupName: 'Priority' },
    ] as GameUrl[]);

    expect(component.gameUrlGroups.map(group => group.name)).toEqual(['Category', 'Priority', 'Ungrouped']);
    expect(component.gameUrlGroups.map(group => group.items.map(url => url.id))).toEqual([[3], [4, 1], [2]]);
  });

  it('routes selected visible products through disclosure and stops when acceptance is needed', () => {
    component.productsFiltered = [
      { productId: 1, fullUrl: 'https://backpack.tf/stats' },
      { productId: 2, fullUrl: 'https://steamcommunity.com/market/' },
    ] as never;
    component.selectedProductIds.add(1);
    component.selectedProductIds.add(2);
    disclosure.openTrustedUrl.and.returnValue('needs-disclosure');

    component.openSelectedProductsButtonClicked();

    expect(disclosure.openTrustedUrl).toHaveBeenCalledOnceWith(
      'https://backpack.tf/stats',
      '/manual-checks',
    );
  });

  it('opens selected products in visible grid order and excludes hidden selections', () => {
    component.productsFiltered = [
      { productId: 2, fullUrl: 'https://steamcommunity.com/market/listings/440/Second' },
      { productId: 1, fullUrl: 'https://steamcommunity.com/market/listings/440/First' },
    ] as never;
    component.selectedProductIds.add(1);
    component.selectedProductIds.add(2);
    component.selectedProductIds.add(99);
    component.openInSteamMode = true;
    disclosure.openTrustedUrl.and.returnValue('opened');

    expect(component.selectedVisibleProductCount).toBe(2);

    component.openSelectedProductsButtonClicked();

    expect(disclosure.openTrustedUrl.calls.allArgs()).toEqual([
      [
        'steam://openurl/https://steamcommunity.com/market/listings/440/Second',
        '/manual-checks',
      ],
      [
        'steam://openurl/https://steamcommunity.com/market/listings/440/First',
        '/manual-checks',
      ],
    ]);
  });

  it('opens batch URLs through the disclosure service without advancing the current item', () => {
    component.selectedGameUrl = {
      scrapingModeId: ScrapingModeEnum.Batch,
      partialUrl: 'https://steamcommunity.com/market/search?q={0}',
    } as never;
    component.currentIndex = 1;
    component.batchSize = 2;
    disclosure.openTrustedUrl.and.returnValue('opened');

    component.startBatchButtonClicked();

    expect(disclosure.openTrustedUrl.calls.allArgs()).toEqual([
      ['https://steamcommunity.com/market/search?q=1', '/manual-checks'],
      ['https://steamcommunity.com/market/search?q=2', '/manual-checks'],
    ]);
    expect(component.currentIndex).toBe(1);
    expect(cdr.markForCheck).toHaveBeenCalled();
  });

  it('opens batch URLs through Steam when Steam mode is checked', () => {
    component.selectedGameUrl = {
      scrapingModeId: ScrapingModeEnum.Batch,
      partialUrl: 'https://steamcommunity.com/market/search?q={0}',
    } as never;
    component.currentIndex = 1;
    component.batchSize = 2;
    component.openInSteamMode = true;
    disclosure.openTrustedUrl.and.returnValue('opened');

    component.startBatchButtonClicked();

    expect(disclosure.openTrustedUrl.calls.allArgs()).toEqual([
      [
        'steam://openurl/https://steamcommunity.com/market/search?q=1',
        '/manual-checks',
      ],
    ]);
    expect(component.currentIndex).toBe(1);
    expect(component.batchSize).toBe(1);
  });

  it('opens manual product batch URLs through Steam when Steam mode is checked', () => {
    component.selectedGameUrl = {
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never;
    component.productsFiltered = [
      { fullUrl: 'https://backpack.tf/stats/Unique/Hat/Tradable/Craftable' },
      { fullUrl: 'https://steamcommunity.com/market/listings/440/Alpha%20Item' },
    ] as never;
    component.currentIndex = 1;
    component.batchSize = 2;
    component.openInSteamMode = true;
    disclosure.openTrustedUrl.and.returnValue('opened');

    component.startBatchButtonClicked();

    expect(disclosure.openTrustedUrl.calls.allArgs()).toEqual([
      [
        'steam://openurl/https://backpack.tf/stats/Unique/Hat/Tradable/Craftable',
        '/manual-checks',
      ],
    ]);
    expect(component.currentIndex).toBe(1);
    expect(component.batchSize).toBe(1);
  });

  it('forces a batch size of one until Steam mode is disabled', () => {
    component.batchSize = 4;

    component.openInSteamMode = true;

    expect(component.openInSteamMode).toBeTrue();
    expect(component.batchSize).toBe(1);

    component.openInSteamMode = false;
    component.batchSize = 3;

    expect(component.openInSteamMode).toBeFalse();
    expect(component.batchSize).toBe(3);
  });

  it('runs and selects the previous batch', () => {
    component.selectedGameUrl = {
      scrapingModeId: ScrapingModeEnum.Batch,
      partialUrl: 'https://steamcommunity.com/market/search?q={0}',
    } as never;
    component.currentIndex = 3;
    component.batchSize = 2;
    disclosure.openTrustedUrl.and.returnValue('opened');

    component.runPreviousBatchButtonClicked();

    expect(disclosure.openTrustedUrl.calls.allArgs()).toEqual([
      ['https://steamcommunity.com/market/search?q=1', '/manual-checks'],
      ['https://steamcommunity.com/market/search?q=2', '/manual-checks'],
    ]);
    expect(component.currentIndex).toBe(1);
  });

  it('runs and selects the next batch', () => {
    component.selectedGameUrl = {
      scrapingModeId: ScrapingModeEnum.Batch,
      partialUrl: 'https://steamcommunity.com/market/search?q={0}',
    } as never;
    component.currentIndex = 1;
    component.batchSize = 2;
    disclosure.openTrustedUrl.and.returnValue('opened');

    component.runNextBatchButtonClicked();

    expect(disclosure.openTrustedUrl.calls.allArgs()).toEqual([
      ['https://steamcommunity.com/market/search?q=3', '/manual-checks'],
      ['https://steamcommunity.com/market/search?q=4', '/manual-checks'],
    ]);
    expect(component.currentIndex).toBe(3);
  });

  it('resets batch settings to one', () => {
    component.currentIndex = 9;
    component.batchSize = 4;

    component.clearBatchButtonClicked();

    expect(component.currentIndex).toBe(1);
    expect(component.batchSize).toBe(1);
  });

  it('uses Steam URLs for product cards when Steam mode is checked', () => {
    const productUrl = 'https://steamcommunity.com/market/listings/440/Alpha%20Item';

    expect(component.getProductOpenUrl(productUrl)).toBe(productUrl);

    component.openInSteamMode = true;

    expect(component.getProductOpenUrl(productUrl)).toBe(
      'steam://openurl/https://steamcommunity.com/market/listings/440/Alpha%20Item',
    );
  });

  it('only enables automated checks for active Manual Batch sources', () => {
    expect(component.isAutomatedCheckEligible({
      isActive: true,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never)).toBeTrue();
    expect(component.isAutomatedCheckEligible({
      isActive: false,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never)).toBeFalse();
    expect(component.isAutomatedCheckEligible({
      isActive: true,
      scrapingModeId: ScrapingModeEnum.Batch,
    } as never)).toBeFalse();
  });

  it('applies partial automated results to the existing product grid', fakeAsync(() => {
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(runDetail('CompletedWithErrors', 1, 1)));
    component.products = [
      {
        productId: 5,
        productName: 'Matched Item',
        isActive: true,
        tags: ['primary'],
        rating: 7,
      },
      {
        productId: 6,
        productName: 'Unmatched Item',
        isActive: true,
        tags: [],
        rating: 3,
      },
    ] as never;

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.products.map((x) => x.productName)).toEqual(['Matched Item', 'Unmatched Item']);
    expect(component.productsFiltered).toEqual(component.products);
    expect(component.getAutomatedMatch(5)?.matchedAssets.length).toBe(1);
    expect(component.automatedCheckWarning).toContain('1 product page(s) failed');
    expect(component.hasAutomatedCheckResult).toBeTrue();
    expect(component.formatDuration(component.automatedRun?.durationMilliseconds)).toBe('1.2 s');
  }));

  it('opens a terminal automated result directly in the result dialog', () => {
    const completed = runDetail('CompletedWithErrors', 1, 1);
    component.automatedRun = completed;

    component.openAutomatedResult();

    expect(dialog.open).toHaveBeenCalledWith(
      ManualCheckTraceDialogComponent,
      jasmine.objectContaining({
        data: { detail: completed, initialView: 'errors' },
      }),
    );
  });

  it('loads current stock for history products and refreshes it when reopened', fakeAsync(() => {
    const completed = runDetail('Succeeded', 1, 0);
    completed.setup.products = [{
      productId: 5, productName: 'Historical name', gameUrlId: 2, gameUrlName: 'Market',
      fullUrl: '', tags: ['primary'], rating: 7,
    }];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(completed));
    gameUrlProductService.existsByGameUrl.and.returnValue(of([
      { productId: 5, currentStock: 12 },
      { productId: 99, currentStock: 3 },
    ] as GameUrlProduct[]));

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(gameUrlProductService.existsByGameUrl).toHaveBeenCalledOnceWith(2);
    expect(component.products.map(product => [product.productId, product.currentStock]))
      .toEqual([[5, 12]]);
    expect(component.products[0].productName).toBe('Historical name');
    expect(component.getAutomatedMatch(5)?.matchedAssets.length).toBe(1);

    gameUrlProductService.existsByGameUrl.and.returnValue(of([
      { productId: 5, currentStock: -2 },
    ] as GameUrlProduct[]));
    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.products[0].currentStock).toBe(-2);
    component.ngOnDestroy();
  }));

  it('refreshes the product menu when a pending exclusion changes on the selected list', () => {
    component.ngOnInit();
    component.gameUrlIdControl.setValue(2);
    manualCheckService.exclusions.and.returnValue(of([3]));

    component.refreshExclusions(2);
    expect(component.savedExclusions().has(3)).toBeTrue();

    manualCheckService.exclusions.and.returnValue(of([]));
    component.refreshExclusions(1);
    expect(component.savedExclusions().has(3)).toBeTrue();
    component.refreshExclusions(2);
    expect(component.savedExclusions().has(3)).toBeFalse();
    component.ngOnDestroy();
  });

  it('lets a slow progress request finish before polling again', fakeAsync(() => {
    const response = new Subject<ManualCheckRunDetail>();
    const run = runDetail('Running', 0, 0);
    dialog.open.and.returnValue({ afterClosed: () => of(run.id) });
    manualCheckService.getRun.and.returnValue(response);

    component.automatedCheckHistoryButtonClicked();
    tick(4100);
    expect(manualCheckService.getRun).toHaveBeenCalledTimes(1);
    response.next(run);
    response.complete();
    expect(component.automatedRun?.id).toBe(run.id);
    tick(1900);
    expect(manualCheckService.getRun).toHaveBeenCalledTimes(2);
    component.ngOnDestroy();
  }));

  it('selects the game and source from history and keeps the run when source options arrive', fakeAsync(() => {
    component.ngOnInit();
    const completed = runDetail('Succeeded', 1, 0);
    const source = {
      id: completed.gameUrlId,
      gameId: completed.gameId,
      name: 'Market',
      isActive: true,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
      itemGroupId: null,
    } as GameUrl;
    component.gameIdControl.setValue(10);
    component.gameUrlIdControl.setValue(20);
    manualCheckService.exclusions.and.returnValue(of([99]));
    component.products = [{ productId: 99, gameUrlId: 20 }] as GameUrlProduct[];
    dialog.open.and.returnValue({ afterClosed: () => of(completed.id) });
    manualCheckService.getRun.and.returnValue(of(completed));

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.gameIdControl.value).toBe(completed.gameId);
    expect(component.gameUrlIdControl.value).toBe(completed.gameUrlId);
    expect(component.savedExclusions().has(99)).toBeTrue();
    expect(component.historicalGameOption?.gameName).toBe(completed.gameName);
    expect(component.selectedGameUrl).toBeNull();
    expect(component.productsFiltered).toEqual([]);

    gameUrls.next([source]);
    expect(component.selectedGameUrl).toBe(source);
    expect(component.gameUrlGroups[0].items).toEqual([source]);
    expect(component.automatedRun).toBe(completed);
    expect(component.getAutomatedMatch(5)).toBeDefined();
    component.ngOnDestroy();
  }));

  it('uses refreshed stock for filters on an already loaded history grid', fakeAsync(() => {
    component.ngOnInit();
    component.products = [
      { productId: 5, gameUrlId: 2, productName: 'Existing', currentStock: 0 },
      { productId: 6, gameUrlId: 2, productName: 'Other', currentStock: 4 },
    ] as GameUrlProduct[];
    component.stockStateFilterControl.setValue('positive');
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(runDetail('Succeeded', 1, 0)));
    gameUrlProductService.existsByGameUrl.and.returnValue(of([
      { productId: 5, currentStock: 8 },
      { productId: 6, currentStock: 0 },
    ] as GameUrlProduct[]));

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.productsFiltered.map(product => product.productId)).toEqual([5]);
    expect(component.productsFiltered[0].currentStock).toBe(8);
    component.ngOnDestroy();
  }));

  it('waits for current stock without canceling a slow history stock request', fakeAsync(() => {
    const currentProducts = new Subject<GameUrlProduct[]>();
    const running = runDetail('Running', 1, 0);
    running.setup.products = [{
      productId: 5, productName: 'Historical', gameUrlId: 2, gameUrlName: 'Market',
      fullUrl: '', tags: [], rating: null,
    }];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(running));
    gameUrlProductService.existsByGameUrl.and.returnValue(currentProducts);

    component.automatedCheckHistoryButtonClicked();
    tick(2000);
    expect(component.products).toEqual([]);
    currentProducts.next([{ productId: 5, currentStock: 9 }] as GameUrlProduct[]);
    currentProducts.complete();
    tick(2000);

    expect(component.products[0].currentStock).toBe(9);
    expect(gameUrlProductService.existsByGameUrl).toHaveBeenCalledOnceWith(2);
    component.ngOnDestroy();
  }));

  it('cancels a pending stock lookup when another history entry is opened', fakeAsync(() => {
    const oldProducts = new Subject<GameUrlProduct[]>();
    const completed = runDetail('Succeeded', 1, 0);
    completed.setup.products = [{
      productId: 5, productName: 'Historical', gameUrlId: 2, gameUrlName: 'Market',
      fullUrl: '', tags: [], rating: null,
    }];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(completed));
    gameUrlProductService.existsByGameUrl.and.returnValues(
      oldProducts,
      of([{ productId: 5, currentStock: 7 }] as GameUrlProduct[]),
    );

    component.automatedCheckHistoryButtonClicked();
    tick(0);
    component.automatedCheckHistoryButtonClicked();
    tick(0);
    oldProducts.next([{ productId: 5, currentStock: 1 }] as GameUrlProduct[]);

    expect(component.products[0].currentStock).toBe(7);
    component.ngOnDestroy();
  }));

  it('does not open the result dialog while the run is still active', () => {
    component.automatedRun = runDetail('Running', 0, 0);
    component.automatedRunActive = true;

    component.openAutomatedResult();

    expect(component.canViewAutomatedResult).toBeFalse();
    expect(dialog.open).not.toHaveBeenCalled();
  });

  it('opens a canceled result with no product failures on the checks view', () => {
    const canceled = runDetail('Canceled', 1, 0);
    component.automatedRun = canceled;

    component.openAutomatedResult();

    expect(dialog.open).toHaveBeenCalledWith(
      ManualCheckTraceDialogComponent,
      jasmine.objectContaining({
        data: { detail: canceled, initialView: 'results' },
      }),
    );
  });

  it('filters the product list to partial matches from a canceled run', () => {
    const canceled = runDetail('Canceled', 1, 0);
    manualCheckService.cancelRun.and.returnValue(of(canceled));
    component.products = [
      {
        productId: 5,
        productName: 'Matched Item',
        fullUrl: 'https://steamcommunity.com/market/listings/440/Matched%20Item',
        isActive: true,
        tags: ['primary'],
        rating: 7,
      },
      {
        productId: 6,
        productName: 'Other Item',
        fullUrl: 'https://steamcommunity.com/market/listings/440/Other%20Item',
        isActive: true,
        tags: [],
        rating: 3,
      },
    ] as never;
    component.automatedRunId = 77;
    component.automatedRunActive = true;

    component.cancelAutomatedRun();
    component.setAutomatedOutcomeFilter('Matched');

    expect(component.canViewAutomatedResult).toBeTrue();
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([5]);
  });

  it('composes matched-only filtering with the existing rating filter', () => {
    const completed = runDetail('Succeeded', 1, 0);
    manualCheckService.cancelRun.and.returnValue(of(completed));
    component.products = [
      { productId: 5, productName: 'Matched Item', isActive: true, communityAverage: 7 },
      { productId: 6, productName: 'Other Item', isActive: true, communityAverage: 10 },
    ] as never;
    component.automatedRunId = 77;
    component.automatedRunActive = true;
    component.cancelAutomatedRun();
    component.searchByRatingFilterControl.setValue(8);

    component.setAutomatedOutcomeFilter('Matched');

    expect(component.productsFiltered).toEqual([]);
  });

  it('uses the matched-only filtered list for opening selected products and clears the filter', () => {
    const completed = runDetail('Succeeded', 1, 0);
    manualCheckService.cancelRun.and.returnValue(of(completed));
    component.products = [
      {
        productId: 5,
        productName: 'Matched Item',
        fullUrl: 'https://steamcommunity.com/market/listings/440/Matched%20Item',
        isActive: true,
      },
      {
        productId: 6,
        productName: 'Other Item',
        fullUrl: 'https://steamcommunity.com/market/listings/440/Other%20Item',
        isActive: true,
      },
    ] as never;
    component.automatedRunId = 77;
    component.automatedRunActive = true;
    disclosure.openTrustedUrl.and.returnValue('opened');
    component.cancelAutomatedRun();
    component.setAutomatedOutcomeFilter('Matched');
    component.selectedProductIds.add(5);
    component.selectedProductIds.add(6);

    component.openSelectedProductsButtonClicked();

    expect(disclosure.openTrustedUrl).toHaveBeenCalledOnceWith(
      'https://steamcommunity.com/market/listings/440/Matched%20Item',
      '/manual-checks',
    );

    component.clearFiltersButtonClicked();

    expect(component.automatedOutcomeFilter).toBe('All');
    expect(component.productsFiltered).toEqual(component.products);
  });

  it('exports only the matched products when the automated filter is enabled', () => {
    const completed = runDetail('Succeeded', 1, 0);
    manualCheckService.cancelRun.and.returnValue(of(completed));
    component.products = [
      { productId: 5, productName: 'Matched Item', isActive: true },
      { productId: 6, productName: 'Other Item', isActive: true },
    ] as never;
    component.automatedRunId = 77;
    component.automatedRunActive = true;
    component.cancelAutomatedRun();
    component.setAutomatedOutcomeFilter('Matched');
    const worksheet = {} as XLSX.WorkSheet;
    const workbook = {} as XLSX.WorkBook;
    const toSheet = spyOn(XLSX.utils, 'json_to_sheet').and.returnValue(worksheet);
    spyOn(XLSX.utils, 'book_new').and.returnValue(workbook);
    spyOn(XLSX.utils, 'book_append_sheet').and.throwError('Stop before browser download.');

    expect(() => component.exportButtonClicked()).toThrowError('Stop before browser download.');

    expect(toSheet).toHaveBeenCalledOnceWith([component.products[0]]);
  });

  it('keeps the loaded product grid after a successful zero-match run', fakeAsync(() => {
    dialog.open.and.returnValue({ afterClosed: () => of(78) });
    manualCheckService.getRun.and.returnValue(of(runDetail('Succeeded', 0, 0)));
    component.products = [{ productId: 8, productName: 'Loaded Item', isActive: true }] as never;

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.products.map((product) => product.productName)).toEqual(['Loaded Item']);
    expect(component.hasAutomatedCheckResult).toBeTrue();
    expect(component.automatedCheckError).toBe('');
  }));

  it('cancels an active automated run and keeps the product grid', () => {
    const canceled = runDetail('Canceled', 0, 0);
    canceled.errorText = 'Canceled by the user before any products were checked.';
    manualCheckService.cancelRun.and.returnValue(of(canceled));
    component.products = [{ productId: 8, productName: 'Loaded Item', isActive: true }] as never;
    component.automatedRunId = 77;
    component.automatedRunActive = true;

    component.cancelAutomatedRun();

    expect(manualCheckService.cancelRun).toHaveBeenCalledOnceWith(77);
    expect(component.automatedRun?.status).toBe('Canceled');
    expect(component.products.map((product) => product.productName)).toEqual(['Loaded Item']);
    expect(component.automatedCheckWarning).toContain('Canceled by the user');
  });

  it('loads the product grid automatically when an automated run starts', fakeAsync(() => {
    const completed = runDetail('Succeeded', 0, 0);
    component.selectedGameUrl = { id: 2 } as never;
    const loadedProduct = {
      productId: 8,
      productName: 'Loaded Item',
      isActive: true,
    } as GameUrlProduct;
    gameUrlProductService.existsByGameUrl.and.returnValue(of([loadedProduct]));
    manualCheckService.createRun.and.returnValue(of({
      runId: 77,
      run: completed,
    }));
    manualCheckService.getRun.and.returnValue(of(completed));

    (component as unknown as {
      startAutomatedRun(
        gameUrlId: number,
        presetId: number,
        presetCombination: null,
        bypassCache: boolean,
        productIds: number[] | null,
      ): void;
    }).startAutomatedRun(2, 3, null, false, null);
    tick(0);

    expect(gameUrlProductService.existsByGameUrl).toHaveBeenCalledOnceWith(2);
    expect(manualCheckService.createRun).toHaveBeenCalledOnceWith({
      gameUrlId: 2,
      presetId: 3,
      presetCombination: null,
      bypassCache: false,
      productIds: null,
    });
    expect(component.products.map((product) => product.productName)).toEqual(['Loaded Item']);
  }));

  it('explains why a member cannot start when presence expires during setup', () => {
    spyOn(component.automationService, 'usage').and.returnValue({
      unlimited: false, remainingSeconds: 240, presenceActive: false,
    } as never);
    component.gameIdControl.setValue(1);
    component.selectedGameUrl = { id: 2, isActive: true, scrapingModeId: ScrapingModeEnum.ManualBatch } as never;
    dialog.open.and.returnValue({ afterClosed: () => of({ mode: 'run', presetId: 3, bypassCache: false }) });
    component.productsFiltered = [{ productId: 42, isActive: true }] as never;
    component.automatedCheckButtonClicked();
    expect(component.automatedCheckError).toContain('inactive');
    expect(manualCheckService.createRun).not.toHaveBeenCalled();
  });

  it('passes the manual refresh choice from the setup panel to the run request', fakeAsync(() => {
    const completed = runDetail('Succeeded', 0, 0);
    component.gameIdControl.setValue(1);
    component.selectedGameUrl = {
      id: 2,
      name: 'Market',
      isActive: true,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never;
    dialog.open.and.returnValue({
      afterClosed: () => of({ mode: 'run', presetId: 3, bypassCache: true }),
    });
    manualCheckService.createRun.and.returnValue(of({ runId: 77, run: completed }));
    manualCheckService.getRun.and.returnValue(of(completed));

    component.productsFiltered = [{ productId: 42, isActive: true }] as never;
    component.automatedCheckButtonClicked();
    tick(0);

    expect(dialog.open).toHaveBeenCalledOnceWith(
      ManualCheckSetupDialogComponent,
      jasmine.objectContaining({
        width: 'min(76rem, 96vw)',
        maxWidth: '96vw',
        maxHeight: '92vh',
        panelClass: 'manual-check-setup-dialog-panel',
        disableClose: true,
      }),
    );
    expect(manualCheckService.createRun).toHaveBeenCalledOnceWith({
      gameUrlId: 2,
      presetId: 3,
      presetCombination: null,
      bypassCache: true,
      productIds: [42],
    });
  }));

  it('passes a preset combination from the setup panel to the run request', fakeAsync(() => {
    const completed = runDetail('Succeeded', 0, 0);
    const presetCombination = {
      listingLimit: 20,
      cooldownMinutes: null,
      cooldownSeconds: null,
      terms: [
        { presetId: 3, operator: null },
        { presetId: 4, operator: 'And' as const },
      ],
    };
    component.gameIdControl.setValue(1);
    component.selectedGameUrl = {
      id: 2,
      name: 'Market',
      isActive: true,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never;
    dialog.open.and.returnValue({
      afterClosed: () => of({ mode: 'run', presetId: null, presetCombination, bypassCache: false }),
    });
    manualCheckService.createRun.and.returnValue(of({ runId: 77, run: completed }));
    manualCheckService.getRun.and.returnValue(of(completed));

    component.productsFiltered = [{ productId: 42, isActive: true }] as never;
    component.automatedCheckButtonClicked();
    tick(0);

    expect(manualCheckService.createRun).toHaveBeenCalledOnceWith({
      gameUrlId: 2,
      presetId: null,
      presetCombination,
      bypassCache: false,
      productIds: [42],
    });
  }));

  it('keeps the active drag and page when run polling refreshes unchanged products', () => {
    component.products = Array.from({ length: 28 }, (_, index) => ({
      gameUrlId: 2, productId: index + 1, productName: String(index + 1), isActive: true,
    } as GameUrlProduct));
    component.productsFiltered = [...component.products];
    component.pageStart = 25;
    component.draggedProduct.set(component.products[26]);
    component.dropIndex.set(25);
    const scanner = component as unknown as { applyAutomatedRun(run: ManualCheckRunDetail): void };
    scanner.applyAutomatedRun(runDetail('Running', 0, 0));
    expect(component.pageStart).toBe(25);
    expect(component.dropIndex()).toBe(25);
    expect(component.draggedProduct()?.productId).toBe(27);
  });

  it('selects only the current page and previews the destination without committing the order', () => {
    component.products = Array.from({ length: 28 }, (_, index) => ({
      productId: index + 1, productName: String(index + 1), isActive: true,
    } as GameUrlProduct));
    component.productsFiltered = [...component.products];
    component.pageStart = 25;
    component.setPageSelected();
    expect([...component.selectedProductIds]).toEqual([26, 27, 28]);
    component.draggedProduct.set(component.products[0]);
    component.dropIndex.set(26);
    expect(component.previewPage.map(product => product.productId)).toEqual([27, 1, 28]);
    expect(component.pageProducts.map(product => product.productId)).toEqual([26, 27, 28]);
    component.endDrag();
    expect(component.previewPage).toEqual(component.pageProducts);
  });

  it('limits checks to visible products and drops selections hidden by filters', () => {
    component.products = [
      { productId: 1, productName: 'Alpha', isActive: true, isFavorite: true },
      { productId: 2, productName: 'Beta', isActive: true, isFavorite: false },
      { productId: 3, productName: 'Gamma', isActive: true, isFavorite: true },
    ] as GameUrlProduct[];
    component.selectedProductIds.add(1);
    component.selectedProductIds.add(2);
    component.toggleFavoritesFilter();
    expect(component.allProductCount).toBe(3);
    expect(component.favoriteCount).toBe(2);
    expect([...component.selectedProductIds]).toEqual([1]);
    expect(component.checkTargets.map(row => row.productId)).toEqual([1]);
    component.setProductSelected(1, false);
    expect(component.checkTargets.map(row => row.productId)).toEqual([1, 3]);
    component.toggleFavoritesFilter();
    expect(component.selectedProductCount).toBe(0);
  });

  it('runs an automated check for selected products in grid order', fakeAsync(() => {
    const completed = runDetail('Succeeded', 0, 0);
    component.gameIdControl.setValue(1);
    component.selectedGameUrl = {
      id: 2,
      name: 'Market',
      isActive: true,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never;
    component.products = [
      { productId: 5, productName: 'First', isActive: true },
      { productId: 6, productName: 'Second', isActive: true },
    ] as never;
    component.productsFiltered = [...component.products];
    component.setProductSelected(6, true);
    component.setProductSelected(5, true);
    dialog.open.and.returnValue({
      afterClosed: () => of({ mode: 'run', presetId: 3, bypassCache: false }),
    });
    manualCheckService.createRun.and.returnValue(of({ runId: 77, run: completed }));
    manualCheckService.getRun.and.returnValue(of(completed));

    component.automatedCheckSelectedProducts();
    tick(0);

    expect(manualCheckService.createRun).toHaveBeenCalledOnceWith({
      gameUrlId: 2,
      presetId: 3,
      presetCombination: null,
      bypassCache: false,
      productIds: [5, 6],
    });
  }));

  it('runs an automated check for one product from its card action', fakeAsync(() => {
    const completed = runDetail('Succeeded', 0, 0);
    const product = { productId: 6, productName: 'Second', isActive: true } as GameUrlProduct;
    component.gameIdControl.setValue(1);
    component.selectedGameUrl = {
      id: 2,
      name: 'Market',
      isActive: true,
      scrapingModeId: ScrapingModeEnum.ManualBatch,
    } as never;
    component.products = [product];
    dialog.open.and.returnValue({
      afterClosed: () => of({ mode: 'run', presetId: 3, bypassCache: true }),
    });
    manualCheckService.createRun.and.returnValue(of({ runId: 77, run: completed }));
    manualCheckService.getRun.and.returnValue(of(completed));

    component.automatedCheckProduct(product);
    tick(0);

    expect(manualCheckService.createRun).toHaveBeenCalledOnceWith({
      gameUrlId: 2,
      presetId: 3,
      presetCombination: null,
      bypassCache: true,
      productIds: [6],
    });
  }));

  it('keeps a removed product visible and allows it to be re-added during the current cycle', () => {
    const product = {
      productId: 6,
      gameUrlId: 2,
      productName: 'Second',
      isActive: true,
    } as GameUrlProduct;
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.products = [product];
    component.productsFiltered = [product];
    component.setProductSelected(product.productId, true);

    component.toggleGameUrlProduct(product);

    expect(gameUrlProductService.bulkUpdate).toHaveBeenCalledOnceWith(2, [], [6]);
    expect(component.products).toEqual([product]);
    expect(component.isProductRemoved(6)).toBeTrue();
    expect(component.isProductSelected(6)).toBeFalse();

    gameUrlProductService.bulkUpdate.calls.reset();
    component.toggleGameUrlProduct(product);

    expect(gameUrlProductService.bulkUpdate).toHaveBeenCalledOnceWith(2, [6], []);
    expect(component.products).toEqual([product]);
    expect(component.isProductRemoved(6)).toBeFalse();
  });

  it('removes all selected products from the Product List in one bulk request', () => {
    const products = [
      { productId: 6, gameUrlId: 2, productName: 'Second', isActive: true },
      { productId: 7, gameUrlId: 2, productName: 'Third', isActive: true },
    ] as GameUrlProduct[];
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.products = products;
    component.productsFiltered = products;
    component.setProductSelected(6, true);
    component.setProductSelected(7, true, true);

    component.removeSelectedProductsFromGameUrl();

    expect(gameUrlProductService.bulkUpdate).toHaveBeenCalledOnceWith(2, [], [6, 7]);
    expect(component.isProductRemoved(6)).toBeTrue();
    expect(component.isProductRemoved(7)).toBeTrue();
    expect(component.selectedProductCount).toBe(0);
    expect(component.isProductRelationUpdating(6)).toBeFalse();
    expect(component.isProductRelationUpdating(7)).toBeFalse();
  });

  it('keeps the selected products attached when a bulk removal fails', () => {
    const products = [
      { productId: 6, gameUrlId: 2, productName: 'Second', isActive: true },
      { productId: 7, gameUrlId: 2, productName: 'Third', isActive: true },
    ] as GameUrlProduct[];
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.products = products;
    component.productsFiltered = products;
    component.setFilteredProductsSelected(true);
    gameUrlProductService.bulkUpdate.and.returnValue(
      throwError(() => new Error('Could not remove the relations.')),
    );

    component.removeSelectedProductsFromGameUrl();

    expect(component.isProductRemoved(6)).toBeFalse();
    expect(component.isProductRemoved(7)).toBeFalse();
    expect(component.selectedProductCount).toBe(2);
    expect(component.productRelationError).toBe('Could not remove the relations.');
    expect(component.isProductRelationUpdating(6)).toBeFalse();
    expect(component.isProductRelationUpdating(7)).toBeFalse();
  });

  it('opens all matches for a product with the run criteria and checked-price trace', () => {
    const completed = runDetail('Succeeded', 1, 0);
    completed.results.productTraces = [{
      productId: 5,
      productName: 'Matched Item',
      fullUrl: '',
      matchEvaluated: true,
      matched: true,
      matchedAssetCount: 1,
      lowestCheckedPriceMinorUnits: 115,
      priceCurrencyCode: 'EUR',
      priceRangeMatched: null,
      steamApiResultJson: null,
      durationMilliseconds: 1,
    }];
    component.automatedRun = completed;
    (component as unknown as { applyAutomatedRun(run: ManualCheckRunDetail): void }).applyAutomatedRun(completed);

    component.openAutomatedMatches(5);

    expect(dialog.open).toHaveBeenCalledWith(
      ManualCheckMatchesDialogComponent,
      jasmine.objectContaining({
        data: jasmine.objectContaining({
          match: completed.results.matches[0],
          criteria: completed.setup.criteria,
          trace: completed.results.productTraces[0],
        }),
      }),
    );
  });

  it('keeps the product membership state unchanged when an update fails', () => {
    const product = {
      productId: 6,
      gameUrlId: 2,
      productName: 'Second',
      isActive: true,
    } as GameUrlProduct;
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.products = [product];
    component.productsFiltered = [product];
    gameUrlProductService.bulkUpdate.and.returnValue(
      throwError(() => new Error('Could not update the relation.')),
    );

    component.toggleGameUrlProduct(product);

    expect(component.products).toEqual([product]);
    expect(component.isProductRemoved(6)).toBeFalse();
    expect(component.productRelationError).toBe('Could not update the relation.');
    expect(component.isProductRelationUpdating(6)).toBeFalse();
  });

  it('keeps a locally removed card available after refreshing the current product grid', () => {
    const product = {
      productId: 6,
      gameUrlId: 2,
      productName: 'Second',
      isActive: true,
    } as GameUrlProduct;
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.products = [product];
    component.productsFiltered = [product];
    gameUrlProductService.existsByGameUrl.and.returnValue(of([]));
    component.toggleGameUrlProduct(product);

    component.showAllButtonClicked();

    expect(component.products).toEqual([product]);
    expect(component.isProductRemoved(6)).toBeTrue();
  });

  it('removes locally detached products from the grid when a new cycle starts', fakeAsync(() => {
    const removedProduct = {
      productId: 6,
      gameUrlId: 2,
      productName: 'Removed',
      isActive: true,
    } as GameUrlProduct;
    const retainedProduct = {
      productId: 7,
      gameUrlId: 2,
      productName: 'Retained',
      isActive: true,
    } as GameUrlProduct;
    const completed = runDetail('Succeeded', 0, 0);
    component.selectedGameUrl = { id: 2 } as GameUrl;
    component.products = [removedProduct, retainedProduct];
    component.productsFiltered = [...component.products];
    component.toggleGameUrlProduct(removedProduct);
    manualCheckService.createRun.and.returnValue(of({ runId: 77, run: completed }));
    manualCheckService.getRun.and.returnValue(of(completed));

    (component as unknown as {
      startAutomatedRun(
        gameUrlId: number,
        presetId: number,
        bypassCache: boolean,
        productIds: number[] | null,
      ): void;
    }).startAutomatedRun(2, 3, false, null);
    tick(0);

    expect(component.products).toEqual([retainedProduct]);
    expect(component.productsFiltered).toEqual([retainedProduct]);
    expect(component.isProductRemoved(6)).toBeFalse();
  }));

  it('filters stock presets and exact values mutually exclusively', () => {
    component.ngOnInit();
    component.products = [
      { productId: 1, productName: 'Negative', currentStock: -1 },
      { productId: 2, productName: 'Zero', currentStock: 0 },
      { productId: 3, productName: 'Positive', currentStock: 2 },
    ] as GameUrlProduct[];
    component.stockStateFilterControl.setValue('negative');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([1]);
    expect(component.searchByStockFilterControl.value).toBeNull();

    component.searchByStockFilterControl.setValue(0);
    expect(component.stockStateFilterControl.value).toBe('all');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([2]);
  });

  it('sorts equal stock values by name and product ID', () => {
    component.ngOnInit();
    component.products = [
      { productId: 3, productName: 'Zulu', currentStock: 5 },
      { productId: 2, productName: 'Alpha', currentStock: -1 },
      { productId: 1, productName: 'Alpha', currentStock: -1 },
    ] as GameUrlProduct[];
    component.productSortControl.setValue('stock-ascending');

    expect(component.productsFiltered.map((product) => product.productId)).toEqual([1, 2, 3]);
  });

  it('orders checked prices in both directions and keeps unavailable prices last', fakeAsync(() => {
    component.ngOnInit();
    const completed = runDetail('Succeeded', 0, 0);
    completed.totalProducts = 3;
    completed.checkedProducts = 3;
    completed.setup.products = [
      { productId: 1, productName: 'Mid', gameUrlId: 2, gameUrlName: 'Market', fullUrl: '', tags: [], rating: null },
      { productId: 2, productName: 'Unavailable', gameUrlId: 2, gameUrlName: 'Market', fullUrl: '', tags: [], rating: null },
      { productId: 3, productName: 'Low', gameUrlId: 2, gameUrlName: 'Market', fullUrl: '', tags: [], rating: null },
    ];
    completed.results.productTraces = [
      { productId: 1, productName: 'Mid', fullUrl: '', matchEvaluated: true, matched: false, matchedAssetCount: 0, lowestCheckedPriceMinorUnits: 250, priceCurrencyCode: 'EUR', priceRangeMatched: null, steamApiResultJson: null, durationMilliseconds: 1 },
      { productId: 2, productName: 'Unavailable', fullUrl: '', matchEvaluated: true, matched: false, matchedAssetCount: 0, lowestCheckedPriceMinorUnits: null, priceCurrencyCode: null, priceRangeMatched: null, steamApiResultJson: null, durationMilliseconds: 1 },
      { productId: 3, productName: 'Low', fullUrl: '', matchEvaluated: true, matched: false, matchedAssetCount: 0, lowestCheckedPriceMinorUnits: 100, priceCurrencyCode: 'EUR', priceRangeMatched: null, steamApiResultJson: null, durationMilliseconds: 1 },
    ];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(completed));

    component.automatedCheckHistoryButtonClicked();
    tick(0);
    component.productSortControl.setValue('price-ascending');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([3, 1, 2]);

    component.productSortControl.setValue('price-descending');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([1, 3, 2]);

    component.productSortControl.setValue('name-ascending');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([3, 1, 2]);

    component.productSortControl.setValue('name-descending');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([2, 1, 3]);
    component.ngOnDestroy();
  }));

  it('updates one card from the authoritative increment response', () => {
    const product = {
      productId: 6,
      gameUrlId: 2,
      productName: 'Second',
      currentStock: 4,
    } as GameUrlProduct;
    component.products = [product];
    component.productsFiltered = [product];
    gameUrlProductService.incrementCurrentStock.and.returnValue(of({ currentStock: 5 }));

    component.incrementCurrentStock(product);

    expect(gameUrlProductService.incrementCurrentStock).toHaveBeenCalledOnceWith(6, 2);
    expect(product.currentStock).toBe(5);
    expect(component.isStockUpdating(6)).toBeFalse();
  });

  it('opens My Inventory and applies the returned final value', () => {
    const product = {
      productId: 6,
      gameUrlId: 2,
      productName: 'Second',
      currentStock: 4,
    } as GameUrlProduct;
    component.products = [product];
    component.productsFiltered = [product];
    dialog.open.and.returnValue({ afterClosed: () => of(-10) });

    component.openAdvancedStock(product);

    expect(dialog.open).toHaveBeenCalledOnceWith(
      AdvancedStockDialogComponent,
      jasmine.objectContaining({
        data: {
          productId: 6,
          gameUrlId: 2,
          gameUrlName: 'Product List #2',
          productName: 'Second',
          currentStock: 4,
        },
      }),
    );
    expect(product.currentStock).toBe(-10);
  });

  it('updates the edited card and its listing link while preserving selection and stock', () => {
    const product = {
      productId: 6, gameUrlId: 2, productName: 'Original', rating: 1, isActive: true,
      currentStock: 4, fullUrl: 'https://example.com/Original',
    } as GameUrlProduct;
    component.products = [product];
    component.selectedProductIds.add(6);
    component.searchByNameFilterControl.setValue('renamed');
    const refreshed = new Subject<GameUrlProduct[]>();
    gameUrlProductService.existsByGameUrl.and.returnValue(refreshed);
    dialog.open.and.returnValue({ afterClosed: () => of({ name: 'Renamed', rating: null, isActive: true }) });

    component.openProductEditor(product);

    expect(dialog.open).toHaveBeenCalledOnceWith(EditProductDialogComponent, jasmine.objectContaining({ data: 6 }));
    expect(component.productsFiltered).toEqual([jasmine.objectContaining({ productName: 'Renamed', rating: null })]);
    expect(product.fullUrl).toBe('');
    refreshed.next([{ ...product, fullUrl: 'https://example.com/Renamed', currentStock: 2 }]);
    expect(product.fullUrl).toBe('https://example.com/Renamed');
    expect(product.currentStock).toBe(4);
    expect(component.isProductSelected(6)).toBeTrue();
  });

  it('removes a deactivated product and its selection from the active grid', () => {
    const product = { productId: 6, gameUrlId: 2, productName: 'Original' } as GameUrlProduct;
    component.products = [product];
    component.productsFiltered = [product];
    component.selectedProductIds.add(6);
    dialog.open.and.returnValue({ afterClosed: () => of({ name: 'Original', rating: null, isActive: false }) });

    component.openProductEditor(product);

    expect(component.productsFiltered).toEqual([]);
    expect(component.isProductSelected(6)).toBeFalse();
    expect(gameUrlProductService.existsByGameUrl).not.toHaveBeenCalled();
  });

  it('leaves the product alone when the editor is canceled', () => {
    const product = { productId: 6, gameUrlId: 2, productName: 'Original' } as GameUrlProduct;
    component.products = [product];
    dialog.open.and.returnValue({ afterClosed: () => of(undefined) });

    component.openProductEditor(product);

    expect(component.products).toEqual([product]);
    expect(product.productName).toBe('Original');
    expect(gameUrlProductService.existsByGameUrl).not.toHaveBeenCalled();
  });

  it('keeps the active grid empty on polling after deactivating its last product', fakeAsync(() => {
    const running = runDetail('Running', 0, 0);
    running.setup.products = [{
      productId: 5, productName: 'Original', gameUrlId: 2, gameUrlName: 'Market',
      fullUrl: '', tags: [], rating: null,
    }];
    manualCheckService.getRun.and.returnValue(of(running));
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    component.automatedCheckHistoryButtonClicked();
    tick(0);
    expect(component.productsFiltered.length).toBe(1);

    dialog.open.and.returnValue({ afterClosed: () => of({ name: 'Original', rating: null, isActive: false }) });
    component.openProductEditor(component.productsFiltered[0]);
    tick(2000);

    expect(component.productsFiltered).toEqual([]);
    component.ngOnDestroy();
  }));


  it('previews forward and reverse ranges without selecting, then applies the previewed range', () => {
    component.productsFiltered = [3, 1, 4, 2].map(productId => ({ productId })) as GameUrlProduct[];
    component.setProductSelected(1, true);
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    expect([...component.productPreviewIds]).toEqual([1, 4, 2]);
    expect([...component.selectedProductIds]).toEqual([1]);
    component.onProductHover(3, new MouseEvent('mouseenter', { shiftKey: true }));
    expect([...component.productPreviewIds]).toEqual([3, 1]);
    component.setProductSelected(3, true, true);
    expect(component.productPreviewIds.size).toBe(0);
    expect(new Set([...component.selectedProductIds])).toEqual(new Set([1, 3]));
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    const pending = [...component.productPreviewIds];
    component.setProductSelected(2, false, true);
    expect(pending.every(id => !new Set([...component.selectedProductIds]).has(id))).toBeTrue();
  });

  it('updates a stationary hover on Shift changes and clears previews on exit, blur and filters', () => {
    component.productsFiltered = [3, 1, 4, 2].map(productId => ({ productId })) as GameUrlProduct[];
    component.setProductSelected(3, true);
    component.onProductHover(2, new MouseEvent('mouseenter'));
    expect(component.productPreviewIds.size).toBe(0);
    component.onProductPreviewKey(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
    expect(component.productPreviewIds.size).toBe(4);
    component.onProductPreviewKey(new KeyboardEvent('keyup', { key: 'Shift' }));
    expect(component.productPreviewIds.size).toBe(0);
    component.onProductPreviewKey(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
    expect(component.productPreviewIds.size).toBe(4);
    component.clearProductPreview();
    expect(component.productPreviewIds.size).toBe(0);
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    component.onProductPreviewBlur();
    expect(component.productPreviewIds.size).toBe(0);
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    component.clearFiltersButtonClicked();
    expect(component.productPreviewIds.size).toBe(0);
  });

  it('previews only visible cards after filtering and clears the preview on sorting', fakeAsync(() => {
    component.ngOnInit();
    component.products = [
      { productId: 3, productName: 'Match', currentStock: 0 },
      { productId: 99, productName: 'Hidden', currentStock: 0 },
      { productId: 1, productName: 'Match', currentStock: 1 },
      { productId: 2, productName: 'Match', currentStock: 2 },
    ] as GameUrlProduct[];
    component.searchByNameFilterControl.setValue('Match');
    tick(249);
    expect(component.productsFiltered).toHaveSize(0);
    tick(1);
    component.setProductSelected(3, true);
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    expect([...component.productPreviewIds]).toEqual([3, 1, 2]);
    expect(component.isProductSelected(99)).toBeFalse();
    component.productSortControl.setValue('stock-descending');
    expect(component.productPreviewIds.size).toBe(0);
    component.ngOnDestroy();
  }));

  it('does not preview without a visible anchor and clears the range on Select All', () => {
    component.productsFiltered = [3, 1, 4, 2].map(productId => ({ productId })) as GameUrlProduct[];
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    expect(component.productPreviewIds.size).toBe(0);
    component.setProductSelected(99, true);
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    expect(component.productPreviewIds.size).toBe(0);
    component.setProductSelected(3, true);
    component.onProductHover(2, new MouseEvent('mouseenter', { shiftKey: true }));
    component.setFilteredProductsSelected(true);
    expect(component.productPreviewIds.size).toBe(0);
  });


 it('selects inclusive forward and reverse Shift ranges in visible grid order', () => {
    component.productsFiltered = [5, 3, 7, 1].map(productId => ({ productId })) as GameUrlProduct[];
    component.setProductSelected(3, true);
    component.setProductSelected(1, true, true);
    expect([...component.selectedProductIds]).toEqual([3, 7, 1]);

    component.setProductSelected(5, true, true);
    expect(component.areAllFilteredProductsSelected).toBeTrue();
  });

  it('deselects a Shift range without changing hidden or outside selections', () => {
    component.productsFiltered = [5, 3, 7, 1].map(productId => ({ productId })) as GameUrlProduct[];
    component.setFilteredProductsSelected(true);
    component.setProductSelected(99, true);
    component.setProductSelected(3, false);
    component.setProductSelected(1, false, true);

    expect([...component.selectedProductIds]).toEqual([5, 99]);
  });

  it('uses a single endpoint when Shift has no visible anchor or after Select All', () => {
    component.productsFiltered = [5, 3, 7].map(productId => ({ productId })) as GameUrlProduct[];
    component.setProductSelected(7, true, true);
    expect([...component.selectedProductIds]).toEqual([7]);
    component.productsFiltered = [component.productsFiltered[0]];
    component.setProductSelected(5, true, true);
    expect([...component.selectedProductIds]).toEqual([7, 5]);

    component.productsFiltered = [5, 3, 7].map(productId => ({ productId })) as GameUrlProduct[];
    component.setFilteredProductsSelected(false);
    component.setProductSelected(7, true, true);
    expect([...component.selectedProductIds]).toEqual([7]);
  });

  it('preserves selection across filters and selects only currently shown products', () => {
    component.products = [
      { productId: 5, productName: 'First', isActive: true },
      { productId: 6, productName: 'Second', isActive: true },
      { productId: 7, productName: 'Third', isActive: true },
    ] as never;
    component.productsFiltered = [component.products[0], component.products[1]];

    component.setFilteredProductsSelected(true);
    component.productsFiltered = [component.products[2]];

    expect(component.selectedProductCount).toBe(2);
    expect(component.isProductSelected(5)).toBeTrue();
    expect(component.isProductSelected(6)).toBeTrue();
    expect(component.isProductSelected(7)).toBeFalse();
  });

  it('filters matched, no-match, failed, and pending outcomes during a running poll', fakeAsync(() => {
    const running = runDetail('Running', 1, 1);
    running.totalProducts = 4;
    running.checkedProducts = 3;
    running.setup.products = [5, 6, 7, 8].map((productId) => ({
      productId,
      productName: `Product ${productId}`,
      gameUrlId: 2,
      gameUrlName: 'Market',
      fullUrl: `https://steamcommunity.com/market/listings/440/Product%20${productId}`,
      tags: [],
      rating: null,
    }));
    running.results.productTraces = [
      { productId: 5, productName: 'Matched', fullUrl: '', matchEvaluated: true, matched: true, matchedAssetCount: 1, lowestCheckedPriceMinorUnits: 115, priceCurrencyCode: 'EUR', priceRangeMatched: null, steamApiResultJson: null, durationMilliseconds: 1 },
      { productId: 6, productName: 'Failed', fullUrl: '', matchEvaluated: false, matched: false, matchedAssetCount: 0, steamApiResultJson: null, durationMilliseconds: 1 },
      { productId: 7, productName: 'No match', fullUrl: '', matchEvaluated: true, matched: false, matchedAssetCount: 0, steamApiResultJson: null, durationMilliseconds: 1 },
    ];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(running));

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.getAutomatedProductOutcome(5)).toBe('Matched');
    expect(component.getAutomatedProductOutcome(6)).toBe('Failed');
    expect(component.getAutomatedProductOutcome(7)).toBe('No match');
    expect(component.getAutomatedProductOutcome(8)).toBe('Pending');
    expect(component.getAutomatedPriceTrace(5)?.priceRangeMatched).toBeNull();
    expect(component.formatAutomatedPrice(component.getAutomatedPriceTrace(5)!)).toContain('1.15');
    expect(component.automatedRunActive).toBeTrue();

    component.setAutomatedOutcomeFilter('Matched');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([5]);
    component.setAutomatedOutcomeFilter('Failed');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([6]);
    component.setAutomatedOutcomeFilter('No match');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([7]);
    component.setAutomatedOutcomeFilter('Pending');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([8]);
    component.setAutomatedOutcomeFilter('All');
    expect(component.productsFiltered.map((product) => product.productId)).toEqual([5, 6, 7, 8]);

    component.ngOnDestroy();
  }));

  it('opens a product Steam API result only when the response is available', fakeAsync(() => {
    const running = runDetail('Running', 0, 0);
    const availableTrace = {
      productId: 5,
      productName: 'Available',
      fullUrl: 'https://steamcommunity.com/market/listings/440/Available',
      matchEvaluated: true,
      matched: false,
      matchedAssetCount: 0,
      steamApiResultJson: '{"success":true}',
      durationMilliseconds: 1,
    };
    running.setup.products = [5, 6].map((productId) => ({
      productId,
      productName: `Product ${productId}`,
      gameUrlId: 2,
      gameUrlName: 'Market',
      fullUrl: `https://steamcommunity.com/market/listings/440/Product%20${productId}`,
      tags: [],
      rating: null,
    }));
    running.results.productTraces = [
      availableTrace,
      {
        ...availableTrace,
        productId: 6,
        productName: 'Unavailable',
        steamApiResultJson: null,
      },
    ];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(running));

    component.automatedCheckHistoryButtonClicked();
    tick(0);
    dialog.open.calls.reset();

    expect(component.getAutomatedSteamApiResult(5)).toBe(availableTrace);
    expect(component.getAutomatedSteamApiResult(6)).toBeNull();

    component.openAutomatedSteamApiResult(5);
    component.openAutomatedSteamApiResult(6);

    expect(dialog.open).toHaveBeenCalledOnceWith(
      ManualCheckSteamResultDialogComponent,
      jasmine.objectContaining({ data: availableTrace }),
    );
    component.ngOnDestroy();
  }));

  it('routes a saved Steam product link through the resolver before a check', () => {
    const aliasUrl = 'https://steamcommunity.com/market/listings/440/L%27Etranger';
    const link = component.getProductResolverUrl({
      productId: 5,
      productName: "L'Etranger",
      gameUrlId: 2,
      gameUrlName: 'Market',
      fullUrl: aliasUrl,
      tags: [],
      rating: null,
      isActive: true,
      currentStock: 0,
    });

    const destination = new URL(link!, window.location.origin);
    expect(destination.pathname).toBe('/manual-checks/open-listing');
    expect(destination.searchParams.get('url')).toBe(aliasUrl);
  });

  it('uses the canonical link from a check for an existing product', fakeAsync(() => {
    const aliasUrl = 'https://steamcommunity.com/market/listings/440/Strange%20Specialized%20Killstreak%20L%27Etranger';
    const canonicalUrl = 'https://steamcommunity.com/market/listings/440/Strange%20Specialized%20Killstreak%20L%27%C3%89tranger';
    const product = {
      productId: 5,
      productName: "Strange Specialized Killstreak L'Etranger",
      gameUrlId: 2,
      gameUrlName: 'Market',
      fullUrl: aliasUrl,
      tags: [],
      rating: null,
    };
    const run = runDetail('Succeeded', 1, 0);
    run.setup.products = [product];
    run.results.productTraces = [{
      productId: product.productId,
      productName: product.productName,
      fullUrl: canonicalUrl,
      matchEvaluated: true,
      matched: false,
      matchedAssetCount: 0,
      steamApiResultJson: '{"success":true}',
      durationMilliseconds: 1,
    }];
    dialog.open.and.returnValue({ afterClosed: () => of(77) });
    manualCheckService.getRun.and.returnValue(of(run));

    component.automatedCheckHistoryButtonClicked();
    tick(0);

    expect(component.getProductListingUrl(component.products[0])).toBe(canonicalUrl);
    expect(component.getProductResolverUrl(component.products[0])).toBeNull();
    expect(component.products[0].fullUrl).toBe(aliasUrl);
    component.ngOnDestroy();
  }));

  it('pauses and continues the same automated run', () => {
    const running = runDetail('Running', 0, 0);
    const pausing = { ...running, status: 'PauseRequested' as const };
    const paused = { ...running, status: 'Paused' as const };
    component.automatedRun = running;
    component.automatedRunId = 77;
    component.automatedRunActive = true;
    manualCheckService.pauseRun.and.returnValue(of(pausing));

    component.pauseAutomatedRun();

    expect(manualCheckService.pauseRun).toHaveBeenCalledOnceWith(77);
    expect(component.automatedRun?.status).toBe('PauseRequested');

    component.automatedRun = paused;
    manualCheckService.continueRun.and.returnValue(of({
      runId: 77,
      run: { ...paused, status: 'Queued' },
    }));

    component.continueAutomatedRun();

    expect(manualCheckService.continueRun).toHaveBeenCalledOnceWith(77);
    expect(component.automatedRun?.status).toBe('Queued');
  });

  it('lets a regular account change the listing limit before resuming', () => {
    isAdmin = false;
    const run = runDetail('Paused', 0, 0);
    component.automatedRun = run;
    component.automatedRunId = run.id;
    component.automatedRunActive = true;
    component.automatedListingLimitDraft = run.setup.listingLimit;
    manualCheckService.continueRun.and.returnValue(of({
      runId: run.id,
      run: { ...run, status: 'Queued' },
    }));

    manualCheckService.updateListingLimit.and.returnValue(of({ ...run, setup: { ...run.setup, listingLimit: 25 } }));
    component.setAutomatedListingLimitDraft(25);
    component.applyAutomatedListingLimit();
    expect(manualCheckService.updateListingLimit).toHaveBeenCalledOnceWith(run.id, 25);
    component.continueAutomatedRun();


    expect(manualCheckService.continueRun).toHaveBeenCalledOnceWith(run.id);
  });

  it('applies a valid paused Top X change before allowing the run to continue', () => {
    const paused = runDetail('Paused', 0, 0);
    const updated = {
      ...paused,
      setup: { ...paused.setup, listingLimit: 25 },
    };
    component.automatedRun = paused;
    component.automatedRunId = paused.id;
    component.automatedRunActive = true;
    component.automatedListingLimitDraft = paused.setup.listingLimit;
    manualCheckService.updateListingLimit.and.returnValue(of(updated));
    manualCheckService.continueRun.and.returnValue(of({
      runId: paused.id,
      run: { ...updated, status: 'Queued' },
    }));

    component.setAutomatedListingLimitDraft(25);
    component.continueAutomatedRun();
    expect(manualCheckService.continueRun).not.toHaveBeenCalled();

    component.applyAutomatedListingLimit();
    expect(manualCheckService.updateListingLimit).toHaveBeenCalledOnceWith(paused.id, 25);
    expect(component.automatedRun?.setup.listingLimit).toBe(25);
    expect(component.automatedListingLimitDirty).toBeFalse();

    component.continueAutomatedRun();
    expect(manualCheckService.continueRun).toHaveBeenCalledOnceWith(paused.id);
  });

  it('includes the resolved product URL in warning tooltips', () => {
    const productUrl = 'https://steamcommunity.com/market/listings/440/Alpha%20Item';
    component.openInSteamMode = true;

    expect(component.getProductOpenTooltip(productUrl)).toBe(
      'Warning: this destination is not verified by SteamApp. Review it carefully before opening. Destination: steam://openurl/https://steamcommunity.com/market/listings/440/Alpha%20Item',
    );
  });

  function runDetail(
    status: ManualCheckRunDetail['status'],
    matches: number,
    failures: number,
  ): ManualCheckRunDetail {
    const now = new Date().toISOString();
    return {
      id: 77,
      presetId: 3,
      presetName: 'Sheens',
      gameId: 1,
      gameName: 'TF2',
      gameUrlId: 2,
      gameUrlName: 'Market',
      totalProducts: matches + failures,
      checkedProducts: matches + failures,
      matchedProducts: matches,
      failedProducts: failures,
      progress: {
        totalProducts: matches + failures,
        checkedProducts: matches + failures,
        matchedProducts: matches,
        failedProducts: failures,
      },
      status,
      date: now,
      startedAtUtc: now,
      completedAtUtc: now,
      durationMilliseconds: 1234,
      correlationId: 'test',
      setup: {
        presetId: 3,
        presetName: 'Sheens',
        gameId: 1,
        gameName: 'TF2',
        gameUrlId: 2,
        gameUrlName: 'Market',
        listingLimit: 10,
        cooldownMinutes: null,
        cooldownSeconds: null,
        bypassCache: false,
        requestedProductIds: null,
        criteria: [{ conditionOperatorId: null, nameContains: null, valueContains: 'Mean Green' }],
        products: [],
        requestedAtUtc: now,
      },
      results: {
        matches: matches ? [{
          productId: 5,
          productName: 'Matched Item',
          gameUrlId: 2,
          gameUrlName: 'Market',
          fullUrl: 'https://steamcommunity.com/market/listings/440/Matched%20Item',
          tags: ['primary'],
          rating: 7,
          matchedAssets: [{
            appId: '440',
            contextId: '2',
            assetId: 'asset',
            classId: 'class',
            instanceId: 'instance',
            marketName: 'Matched Item',
            iconUrl: '',
            descriptions: [{
              name: 'attribute',
              value: 'Sheen: Mean Green',
              color: '7ea9d1',
              matchedCriterionIndexes: [0],
            }],
          }],
        }] : [],
        productTraces: [],
        errors: failures ? [{
          productId: 6,
          productName: 'Failed Item',
          fullUrl: 'https://steamcommunity.com/market/listings/440/Failed%20Item',
          error: 'timeout',
        }] : [],
      },
      errorText: status === 'Failed'
        ? 'failed'
        : status === 'Canceled'
          ? 'Canceled by the user.'
          : null,
    };
  }
});
