import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  signal,
} from '@angular/core';
import { PendingProductsComponent } from './pending-products.component';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  BehaviorSubject,
  catchError,
  concatMap,
  exhaustMap,
  finalize,
  map,
  merge,
  Observable,
  of,
  debounceTime,
  startWith,
  Subject,
  switchMap,
  takeUntil,
  takeWhile,
  timer,
} from 'rxjs';
import * as XLSX from 'xlsx';

import {
  Game,
  GameUrl,
  GameUrlProduct,
  GameUrlProductCurrentStock,
  ManualCheckProductError,
  ManualCheckProductResult,
  ManualCheckProductTrace,
  ManualCheckPresetCombinationWrite,
  ManualCheckRunDetail,
  ScrapingModeEnum,
  Tag,
} from '../../models';
import {
  ExternalLinkDisclosureService,
  GameService,
  GameUrlProductService,
  GameUrlService,
  AuthService,
  AutomationService,
  ManualCheckService,
  TagService,
} from '../../services';
import { MatTooltip } from "@angular/material/tooltip";
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import {
  ExternalLinkDirective,
  externalUrlWarning,
  formatDuration,
  openableExternalUrl,
  openableSteamUrl,
  steamMarketListingAppId,
} from '../../common';
import {
  ManualCheckSetupDialogComponent,
  ManualCheckSetupDialogData,
  ManualCheckSetupDialogResult,
} from './manual-check-setup-dialog.component';
import {
  ManualCheckHistoryDialogComponent,
} from './manual-check-history-dialog.component';
import {
  ManualCheckTraceDialogComponent,
  ManualCheckTraceDialogData,
  ManualCheckTraceView,
} from './manual-check-trace-dialog.component';
import { ManualCheckSteamResultDialogComponent } from './manual-check-steam-result-dialog.component';
import {
  ManualCheckMatchesDialogComponent,
  ManualCheckMatchesDialogData,
} from './manual-check-matches-dialog.component';
import { groupByItemGroup, ItemGroupSection } from '../../common/item-grouping';
import { EditProductDialogComponent, EditedProduct } from './edit-product-dialog.component';
import {
  AdvancedStockDialogComponent,
  AdvancedStockDialogData,
} from './advanced-stock-dialog.component';

type StockStateFilter = 'all' | 'negative' | 'zero' | 'positive';
type ProductSort =
  | 'default'
  | 'price-ascending'
  | 'price-descending'
  | 'stock-ascending'
  | 'stock-descending'
  | 'name-ascending'
  | 'name-descending';
type AutomatedOutcomeFilter = 'All' | 'Matched' | 'Failed' | 'Pending' | 'No match';

@Component({
  selector: 'steam-manual-mode-v2',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PendingProductsComponent,
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    MatTooltip,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    ExternalLinkDirective,
],
  templateUrl: './manual-mode-v2.html',
  styleUrl: './manual-mode-v2.scss',
  host: {
    '(document:keydown)': 'onProductPreviewKey($event)',
    '(document:keyup)': 'onProductPreviewKey($event)',
    '(window:blur)': 'onProductPreviewBlur()',
  },
})
export class ManualModeV2 implements OnInit, OnDestroy {
  readonly formatDuration = formatDuration;
  readonly externalUrlWarning = externalUrlWarning;
  readonly openableExternalUrl = openableExternalUrl;

  currentIndex: number | null = 1;
  batchSize: number | null = 1;
  private openInSteamModeValue = false;

  get openInSteamMode(): boolean {
    return this.openInSteamModeValue;
  }

  set openInSteamMode(enabled: boolean) {
    this.openInSteamModeValue = enabled;
    if (enabled) {
      this.batchSize = 1;
    }
  }


  readonly games$ = new BehaviorSubject<readonly Game[]>([]);
  readonly gameUrlsFiltered$ = new BehaviorSubject<readonly GameUrl[]>([]);

  selectedGameUrl: GameUrl | null = null;

  products: GameUrlProduct[] = [];
  productsFiltered: GameUrlProduct[] = [];
  automatedRun: ManualCheckRunDetail | null = null;
  automatedRunId: number | null = null;
  automatedRunActive = false;
  automatedCancelPending = false;
  automatedPausePending = false;
  automatedContinuePending = false;
  automatedListingLimitDraft: number | null = null;
  automatedListingLimitDirty = false;
  automatedListingLimitPending = false;
  hasAutomatedCheckResult = false;
  automatedOutcomeFilter: AutomatedOutcomeFilter = 'All';
  automatedCheckWarning = '';
  automatedCheckError = '';
  productRelationError = '';
  readonly selectedProductIds = new Set<number>();
  favoritesOnly = false;
  gridLoading = false;
  allProductCount = 0;
  favoriteCount = 0;
  private gridRevision = 0;
  private readonly cancelGridLoad = new Subject<void>();
  readonly pageSizes = [25, 50, 100, 'All'] as const;
  private get pageSizeKey(): string | null {
    const id = this.auth.getCurrentUser()?.id;
    return id ? `manual-mode-v2.page-size.${id}` : null;
  }

  private readPageSize(): number | 'All' {
    try {
      const key = this.pageSizeKey;
      const saved = key && localStorage.getItem(key);
      return this.pageSizes.find(size => String(size) === saved) ?? 25;
    } catch {
      return 25;
    }
  }

  selectedPageSize = this.readPageSize();

  get pageSize(): number {
    return this.selectedPageSize === 'All' ? Math.max(1, this.productsFiltered.length) : this.selectedPageSize;
  }

  changePageSize(size: number | 'All'): void {
    this.endDrag();
    this.selectedPageSize = size;
    this.pageStart = Math.floor(this.pageStart / this.pageSize) * this.pageSize;
    try {
      const key = this.pageSizeKey;
      if (key) localStorage.setItem(key, String(size));
    } catch {
      // The grid remains usable when browser storage is disabled.
    }
  }
  readonly moving = signal(false);
  readonly draggedId = signal<number | null>(null);
  readonly edge = signal(0);
  readonly dropIndex = signal<number | null>(null);
  readonly draggedProduct = signal<GameUrlProduct | null>(null);
  private edgeTimer?: ReturnType<typeof setInterval>;
  private dragOrigin = 0;

  get canMove(): boolean {
    return !this.gridLoading && !this.moving() && this.productSortControl.value === 'default' &&
      this.productsFiltered.length === this.products.length && this.removedProductIds.size === 0 &&
      !this.favoritesOnly && !this.searchByNameFilterControl.value && !this.tagsFilter.length &&
      this.searchByStockFilterControl.value === null && this.stockStateFilterControl.value === 'all' && this.searchByRatingFilterControl.value === null &&
      this.automatedOutcomeFilter === 'All' && this.products.length > 1 && this.products.length <= 10000;
  }

  private pointer: number | null = null;
  private pointerGrid: HTMLElement | null = null;

  private preview: HTMLElement | null = null;
  private readonly reorderAnimations = new WeakMap<HTMLElement, Animation>();
  private sourceIndex = -1;
  private grabOffset = { x: 0, y: 0 };

  private positionPreview(event: PointerEvent): void {
    if (!this.preview) return;
    this.preview.style.left = Math.round(event.clientX - this.grabOffset.x) + 'px';
    this.preview.style.top = Math.round(event.clientY - this.grabOffset.y) + 'px';
  }

  private previewDrop(index: number | null): void {
    const grid = this.pointerGrid;
    if (!grid || this.dropIndex() === index) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.dropIndex.set(index);
      return;
    }

    // Animate the contents while the grid slots stay still for hit testing.
    const cards = grid.querySelectorAll<HTMLElement>('[data-card-index]:not(.drag-source) .product-face');
    const before = Array.from(cards, card => ({ card, rect: card.getBoundingClientRect() }));
    for (const { card } of before) {
      this.reorderAnimations.get(card)?.cancel();
    }
    this.dropIndex.set(index);
    this.cdr.detectChanges();
    for (const { card, rect } of before) {
      if (!grid.contains(card)) continue;
      const target = card.getBoundingClientRect();
      const dx = rect.left - target.left;
      const dy = rect.top - target.top;
      if (dx || dy) {
        const motion = card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: 170, easing: 'ease-out' });
        this.reorderAnimations.set(card, motion);
      }
    }
  }

  get previewPage(): GameUrlProduct[] {
    const target = this.dropIndex();
    const item = this.draggedProduct();
    if (target === null || !item) return this.pageProducts;
    // Only the interval between the old and new positions changes.
    const from = this.sourceIndex >= 0 ? this.sourceIndex : this.products.indexOf(item);
    return this.pageProducts.map((product, index) => {
      const slot = this.pageStart + index;
      if (slot === target) return item;
      if (from <= slot && slot < target) return this.products[slot + 1];
      if (target < slot && slot <= from) return this.products[slot - 1];
      return product;
    });
  }

  startDrag(event: PointerEvent, id: number, grid: HTMLElement): void {
    if (!this.canMove || !event.isPrimary || event.button !== 0 || this.pointer !== null) return;
    this.sourceIndex = this.products.findIndex(item => item.productId === id);
    if (this.sourceIndex < 0) return;
    this.dragOrigin = this.pageStart;
    this.pointer = event.pointerId;
    this.pointerGrid = grid;
    // Keep a simple click on the handle. Transfer capture before paging can detach it.
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    const face = (event.currentTarget as HTMLElement).closest<HTMLElement>('.product-face');
    if (face) {
      const rect = face.getBoundingClientRect();
      this.grabOffset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const preview = face.cloneNode(true) as HTMLElement;
      preview.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
      preview.inert = true;
      preview.classList.add('moving-product');
      preview.style.width = rect.width + 'px';
      preview.style.height = rect.height + 'px';
      this.preview = preview;
      this.positionPreview(event);
      grid.appendChild(preview);
    }
    this.draggedProduct.set(this.products[this.sourceIndex]);
    this.draggedId.set(id);
    this.clearProductPreview();
  }

  dragOverGrid(event: PointerEvent): void {
    const id = this.draggedId();
    const grid = this.pointerGrid;
    if (id === null || !grid || this.pointer !== event.pointerId) return;
    this.positionPreview(event);
    if (event.type === 'pointermove' && !grid.hasPointerCapture(event.pointerId)) {
      grid.setPointerCapture(event.pointerId);
    }
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const zone = target?.closest<HTMLElement>('[data-page-edge]');
    if (zone && grid.contains(zone)) {
      this.previewDrop(null);
      this.hoverEdge(Number(zone.dataset['pageEdge']));
      return;
    }

    this.leaveEdge();
    const card = target?.closest<HTMLElement>('[data-card-index]');
    if (!card || !grid.contains(card)) {
      this.previewDrop(null);
      return;
    }
    const rect = card.getBoundingClientRect();
    const slot = this.pageStart + Number(card.dataset['cardIndex']) + Number(event.clientX > rect.left + rect.width / 2);
    this.previewDrop(slot - Number(this.sourceIndex < slot));
  }

  private hoverEdge(direction: number): void {
    if (this.edge() === direction) return;
    this.leaveEdge();
    this.edge.set(direction);
    this.edgeTimer = setInterval(() => {
      this.movePage(direction);
      this.cdr.markForCheck();
      if ((direction < 0 && this.pageStart === 0) || (direction > 0 && this.pageStart + this.pageSize >= this.products.length)) {
        this.leaveEdge();
      }
    }, 500);
  }

  private leaveEdge(): void {
    clearInterval(this.edgeTimer);
    this.edge.set(0);
  }

  endDrag(): void {
    this.leaveEdge();
    if (this.draggedId() !== null) this.pageStart = this.dragOrigin;
    this.draggedId.set(null);
    this.preview?.remove();
    this.preview = null;
    this.sourceIndex = -1;
    this.draggedProduct.set(null);
    this.dropIndex.set(null);
    if (this.pointer !== null && this.pointerGrid?.hasPointerCapture(this.pointer)) {
      this.pointerGrid.releasePointerCapture(this.pointer);
    }
    this.pointerGrid = null;
    this.pointer = null;
  }

  dropCard(event: PointerEvent): void {
    if (this.pointer !== event.pointerId) return;
    this.dragOverGrid(event);
    const id = this.draggedId();
    const target = this.dropIndex();
    this.endDrag();
    if (id !== null && target !== null) this.savePosition(id, target + 1);
  }

  savePosition(id: number, position: number): void {
    const listId = this.selectedGameUrl?.id;
    const from = this.products.findIndex(product => product.productId === id);
    if (!listId || !this.canMove || from < 0 || !Number.isInteger(position) || position < 1 ||
        position > this.products.length || from === position - 1) return;

    this.moving.set(true);
    this.productRelationError = '';
    this.gameUrlProductService.moveProduct(listId, id, position, this.products.map(row => row.productId))
      .pipe(takeUntil(this.destroy$), finalize(() => this.moving.set(false)))
      .subscribe({
        next: () => {
          if (this.selectedGameUrl?.id !== listId) return;
          const item = this.products.find(row => row.productId === id);
          if (!item || this.products[from] !== item) {
            this.loadProductsGrid(listId);
            return;
          }
          this.products.splice(from, 1);
          this.products.splice(position - 1, 0, item);
          this.loadFilteredProducts();
          if (this.canShowPosition(position)) {
            this.pageStart = Math.floor((position - 1) / this.pageSize) * this.pageSize;
          }
          this.cdr.markForCheck();
        },
        error: error => {
          if (this.selectedGameUrl?.id !== listId) return;
          if (error.status === 409) {
            this.loadProductsGrid(listId);
            this.productRelationError = 'The list changed. Your move was not saved. Try again after the refresh.';
          } else {
            this.productRelationError = 'The move could not be saved.';
          }
          this.cdr.markForCheck();
        },
      });
  }

  private canShowPosition(position: number): boolean {
    return this.productsFiltered.length === this.products.length && position <= this.productsFiltered.length;
  }

  pageStart = 0;

  get pageProducts(): GameUrlProduct[] {
    return this.productsFiltered.slice(this.pageStart, this.pageStart + this.pageSize);
  }

  movePage(direction: number): void {
    const next = this.pageStart + direction * this.pageSize;
    if (next >= 0 && next < this.productsFiltered.length) {
      this.pageStart = next;
      this.clearProductPreview();
      this.productSelectionAnchor = null;
    }
  }

  savingFavorites = false;
  favoriteError = '';
  ratingError = '';
  savingRatingId: number | null = null;
  readonly removedProductIds = new Set<number>();
  readonly productRelationUpdatingIds = new Set<number>();
  private productSelectionAnchor: number | null = null;

  readonly productPreviewIds = new Set<number>();
  private hoveredProductId: number | null = null;
  private productPreviewShiftHeld = false;

  onProductHover(productId: number, event: MouseEvent): void {
    this.hoveredProductId = productId;
    this.productPreviewShiftHeld = event.shiftKey;
    this.updateProductPreview();
  }

  onProductPreviewKey(event: KeyboardEvent): void {
    this.productPreviewShiftHeld = event.shiftKey;
    this.updateProductPreview();
  }

  clearProductPreview(): void {
    this.hoveredProductId = null;
    this.productPreviewIds.clear();
    this.cdr.markForCheck();
  }

  onProductPreviewBlur(): void {
    this.productPreviewShiftHeld = false;
    this.clearProductPreview();
  }

  private updateProductPreview(): void {
    this.productPreviewIds.clear();
    if (this.productPreviewShiftHeld && this.hoveredProductId !== null && this.productSelectionAnchor !== null) {
      const visible = this.productsFiltered;
      const anchorIndex = visible.findIndex(product => product.productId === this.productSelectionAnchor);
      const endpointIndex = visible.findIndex(product => product.productId === this.hoveredProductId);
      if (anchorIndex >= 0 && endpointIndex >= 0) {
        for (const product of visible.slice(Math.min(anchorIndex, endpointIndex), Math.max(anchorIndex, endpointIndex) + 1)) {
          this.productPreviewIds.add(product.productId);
        }
      }
    }
    this.cdr.markForCheck();
  }


  readonly gameIdControl = new FormControl<number | null>(null);
  readonly savedExclusions = signal(new Set<number>());
  private readonly refreshExclusions$ = new Subject<number>();

  refreshExclusions(listId: number): void {
    if (this.gameUrlIdControl.value === listId) {
      this.refreshExclusions$.next(listId);
    }
  }

  restoreProduct(listId: number, productId: number): void {
    this.manualCheckService.restore(listId, productId).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        if (this.gameUrlIdControl.value === listId) {
          this.savedExclusions.update(ids => {
            const remaining = new Set(ids);
            remaining.delete(productId);
            return remaining;
          });
        }
      },
      error: () => {
        this.automatedCheckError = 'Unable to restore this product.';
        this.cdr.markForCheck();
      },
    });
  }

  readonly gameUrlIdControl = new FormControl<number | null>(null);

  readonly searchByNameFilterControl = new FormControl<string>('', {
    nonNullable: true,
  });

  readonly searchByRatingFilterControl = new FormControl<number | null>(null);
  readonly searchByStockFilterControl = new FormControl<number | null>(null);
  readonly stockStateFilterControl = new FormControl<StockStateFilter>('all', { nonNullable: true });
  readonly productSortControl = new FormControl<ProductSort>('default', { nonNullable: true });

  readonly tagSelectControl = new FormControl<Tag | null>({
    value: null,
    disabled: true,
  });

  gameTagsFilter: Tag[] = [];
  tagsFilter: string[] = [];

  private readonly destroy$ = new Subject<void>();
  private readonly automatedRunStop$ = new Subject<void>();

  private games: Game[] = [];
  private gameUrlsAll: GameUrl[] = [];
  private gameTagsAll: Tag[] = [];
  private readonly automatedMatches = new Map<number, ManualCheckProductResult>();
  private readonly automatedProductTraces = new Map<number, ManualCheckProductTrace>();
  private readonly automatedProductErrors = new Map<number, ManualCheckProductError>();
  readonly skippedThisRun = signal(new Set<number>());
  readonly skippingProduct = signal<number | null>(null);
  private readonly automatedTargetProductIds = new Set<number>();
  private readonly lastPresetByGameUrl = new Map<number, number>();
  readonly stockUpdatingProductIds = new Set<number>();

  constructor(
    private readonly gameService: GameService,
    private readonly gameUrlService: GameUrlService,
    private readonly gameUrlProductService: GameUrlProductService,
    private readonly tagsService: TagService,
    private readonly manualCheckService: ManualCheckService,
    private readonly dialog: MatDialog,
    private readonly cdr: ChangeDetectorRef,
    private readonly externalLinkDisclosure: ExternalLinkDisclosureService,
    readonly automationService: AutomationService,
    private readonly auth: AuthService,
  ) {}

  get isAdmin(): boolean {
    return this.auth.getCurrentUser()?.isAdmin === true;
  }

  get automationUsageText(): string {
    const usage = this.automationService.usage();
    if (!usage) return 'Checking automation allowance…';
    if (usage.unlimited) return 'Automation allowance: unlimited';
    const remaining = Math.max(0, usage.remainingSeconds ?? 0);
    return `Automation allowance: ${Math.floor(remaining / 60)}m ${remaining % 60}s remaining`;
  }

  get automationBlockReason(): string {
    const usage = this.automationService.usage();
    if (!usage) return 'Waiting for your automation allowance. Refresh to try again.';
    if (usage.unlimited) return '';
    if (!usage.presenceActive) return 'Your browser session is inactive. Return to this tab and refresh the allowance.';
    if ((usage.remainingSeconds ?? 0) <= 0) return 'Your automation allowance has been used up. Try again when it renews.';
    return '';
  }

  get automationUnavailable(): boolean {
    return !!this.automationBlockReason;
  }

  get automationPauseMessage(): string | null {
    switch (this.automatedRun?.pauseReason) {
      case 'PresenceLost': return 'Paused because no active browser tab was detected.';
      case 'QuotaExceeded': return 'Paused because the rolling automation allowance was used.';
      case 'SystemRecovery': return 'Paused during server recovery. Resume when ready.';
      case 'UserRequested': return 'Paused by you.';
      default: return null;
    }
  }

  get gameTagGroups(): readonly ItemGroupSection<Tag>[] {
    return groupByItemGroup(this.gameTagsFilter);
  }

  get gameUrlGroups(): readonly ItemGroupSection<GameUrl>[] {
    return groupByItemGroup(this.gameUrlsFiltered$.value);
  }

  get historicalGameOption(): ManualCheckRunDetail | null {
    const run = this.automatedRun;
    return run && this.gameIdControl.value === run.gameId && !this.games.some((game) => game.id === run.gameId)
      ? run
      : null;
  }

  ngOnInit(): void {
    this.automationService.refreshUsage();
    this.loadGames();
    this.loadGameUrls();
    this.loadGameTags();

    this.gameIdControl.valueChanges
      .pipe(startWith(this.gameIdControl.value), takeUntil(this.destroy$))
      .subscribe((gameId) => {
        this.applySourceFilters(gameId);
      });

    merge(this.gameUrlIdControl.valueChanges, this.refreshExclusions$).pipe(
      startWith(this.gameUrlIdControl.value),
      switchMap(id => id === null ? of([]) : this.manualCheckService.exclusions(id).pipe(
        catchError(() => of([])),
      )),
      takeUntil(this.destroy$),
    ).subscribe(ids => {
      this.savedExclusions.set(new Set(ids));
    });

    this.gameUrlIdControl.valueChanges
      .pipe(startWith(this.gameUrlIdControl.value), takeUntil(this.destroy$))
      .subscribe((gameUrlId) => {
        if (gameUrlId === null) {
          this.gridRevision++;
          this.cancelGridLoad.next();
          this.gridLoading = false;
          this.selectedGameUrl = null;
          this.products = [];
          this.productsFiltered = [];
          this.resetProductRelationState();
          this.clearProductSelection();
          this.resetAutomatedCheck();
          this.cdr.markForCheck();
          return;
        }

        this.selectedGameUrl =
          this.gameUrlsFiltered$.value.find((u) => u.id === gameUrlId) ?? null;

        this.gridRevision++;
        this.cancelGridLoad.next();
        this.gridLoading = false;
        this.products = [];
        this.productsFiltered = [];
        this.clearBatchButtonClicked();
        this.resetProductRelationState();
        this.clearProductSelection();
        this.resetAutomatedCheck();

        this.cdr.markForCheck();
      });

    this.searchByNameFilterControl.valueChanges
      .pipe(debounceTime(250), takeUntil(this.destroy$))
      .subscribe(() => {
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      });

    this.searchByRatingFilterControl.valueChanges
      .pipe(startWith(this.searchByRatingFilterControl.value), takeUntil(this.destroy$))
      .subscribe(() => {
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      });

    this.searchByStockFilterControl.valueChanges
      .pipe(startWith(this.searchByStockFilterControl.value), takeUntil(this.destroy$))
      .subscribe((stock) => {
        if (stock !== null) {
          this.stockStateFilterControl.setValue('all', { emitEvent: false });
        }
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      });

    this.stockStateFilterControl.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe((state) => {
        if (state !== 'all') {
          this.searchByStockFilterControl.setValue(null, { emitEvent: false });
        }
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      });

    this.productSortControl.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => {
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      });

    this.tagSelectControl.valueChanges
      .pipe(takeUntil(this.destroy$))
      .subscribe((tag) => {
        if (tag === null) {
          return;
        }
        this.onTagSelectedFromSelect(tag);
      });
  }

  ngOnDestroy(): void {
    this.endDrag();
    this.automatedRunStop$.next();
    this.automatedRunStop$.complete();
    this.destroy$.next();
    this.destroy$.complete();
  }

  exportButtonClicked(): void {
    const dataToExport = this.productsFiltered;

    const worksheet: XLSX.WorkSheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook: XLSX.WorkBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Data');

    const today = new Date();
    XLSX.writeFile(workbook, `Export_${today.toDateString()}_Products.xlsx`);
  }

  clearButtonClicked(): void {
    this.gameIdControl.setValue(null);
    this.gameUrlIdControl.setValue(null);

    this.products = [];
    this.productsFiltered = [];
    this.resetProductRelationState();
    this.clearProductSelection();
    this.resetAutomatedCheck();

    this.clearFiltersButtonClicked();
  }

  showAllButtonClicked(): void {
    if (this.selectedGameUrl === null) {
      return;
    }

    this.resetAutomatedCheck();
    this.loadProductsGrid(this.selectedGameUrl.id);
  }

  get eligibleFavorites(): GameUrlProduct[] {
    return this.products.filter((row) => row.gameUrlId === this.selectedGameUrl?.id &&
      row.isActive && row.isFavorite && !this.isProductRemoved(row.productId));
  }

  toggleFavoritesFilter(): void {
    this.favoritesOnly = !this.favoritesOnly;
    this.loadFilteredProducts();
  }

  openFavorites(): void {
    this.openTrustedUrls(this.eligibleFavorites.map((row) => this.getProductListingUrl(row)));
  }

  saveRating(product: GameUrlProduct, score: number): void {
    if (this.savingRatingId !== null || !product.isActive || this.isProductRemoved(product.productId)) {
      return;
    }
    this.ratingError = '';
    this.savingRatingId = product.productId;
    this.gameUrlProductService.setRating(product.productId, score).pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        this.savingRatingId = null;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: (summary) => {
        this.products = this.products.map((row) =>
          row.productId === product.productId ? { ...row, ...summary } : row);
        this.loadFilteredProducts();
      },
      error: (error) => {
        this.ratingError = this.getRequestError(error, 'Unable to save your rating. Try again.');
      },
    });
  }

  saveFavorites(isFavorite: boolean, product?: GameUrlProduct): void {
    const gameUrlId = this.selectedGameUrl?.id;
    if (gameUrlId === undefined || this.savingFavorites) {
      return;
    }
    const rows = product ? [product] : this.products.filter((row) => this.selectedProductIds.has(row.productId));
    const ids = rows.filter((row) => row.gameUrlId === gameUrlId && row.isActive &&
      !this.isProductRemoved(row.productId) && !!row.isFavorite !== isFavorite).map((row) => row.productId);
    if (ids.length === 0) {
      return;
    }

    this.favoriteError = '';
    this.savingFavorites = true;
    this.gameUrlProductService.setFavorites(gameUrlId, ids, isFavorite).pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        this.savingFavorites = false;
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: () => {
        const updated = new Set(ids);
        this.products = this.products.map((row) => updated.has(row.productId) ? { ...row, isFavorite } : row);
        this.loadFilteredProducts();
      },
      error: (error) => {
        this.favoriteError = this.getRequestError(error, 'Unable to save favorites. Reload products and try again.');
      },
    });
  }

  automatedCheckButtonClicked(): void {
    const ids = this.checkTargets.map(row => row.productId);
    if (ids.length > 0 && ids.length <= 10000 && !this.gridLoading) {
      this.openAutomatedCheckSetup(ids);
    }
  }

  get checkTargets(): GameUrlProduct[] {
    return this.productsFiltered.filter(row => row.isActive && !this.isProductRemoved(row.productId) &&
      !this.isProductRelationUpdating(row.productId) &&
      (this.selectedProductIds.size === 0 || this.selectedProductIds.has(row.productId)));
  }

  automatedCheckSelectedProducts(): void {
    const productIds = this.products
      .filter((product) => this.selectedProductIds.has(product.productId))
      .map((product) => product.productId);
    if (productIds.length === 0) {
      return;
    }

    this.openAutomatedCheckSetup(productIds);
  }

  automatedCheckProduct(product: GameUrlProduct): void {
    this.openAutomatedCheckSetup([product.productId]);
  }

  incrementCurrentStock(product: GameUrlProduct): void {
    if (this.isStockUpdating(product.productId)) { return; }
    this.updateProductStock(
      product,
      this.gameUrlProductService.incrementCurrentStock(product.productId, product.gameUrlId),
    );
  }

  decrementCurrentStock(product: GameUrlProduct): void {
    if (this.isStockUpdating(product.productId)) { return; }
    this.updateProductStock(
      product,
      this.gameUrlProductService.decrementCurrentStock(product.productId, product.gameUrlId),
    );
  }

  isStockUpdating(productId: number): boolean {
    return this.stockUpdatingProductIds.has(productId);
  }

  openProductEditor(product: GameUrlProduct): void {
    if (!this.isAdmin) {
      return;
    }
    this.dialog.open<EditProductDialogComponent, number, EditedProduct>(EditProductDialogComponent, {
      data: product.productId,
      width: '28rem',
    }).afterClosed().pipe(takeUntil(this.destroy$)).subscribe((saved) => {
      if (!saved) { return; }

      const current = this.products.find((row) => row.productId === product.productId);
      if (!current) { return; }

      if (!saved.isActive) {
        this.products = this.products.filter((row) => row !== current);
        this.selectedProductIds.delete(current.productId);
        this.removedProductIds.delete(current.productId);
      } else {
        const renamed = current.productName !== saved.name;
        current.productName = saved.name;
        current.rating = saved.rating;
        current.isActive = saved.isActive;

        if (renamed) {
          current.fullUrl = '';
          this.gameUrlProductService.existsByGameUrl(current.gameUrlId)
            .pipe(takeUntil(this.destroy$)).subscribe({
              next: (rows) => {
                const refreshed = rows.find((row) => row.productId === current.productId);
                const displayed = this.products.find((row) =>
                  row.productId === current.productId && row.gameUrlId === current.gameUrlId);
                if (displayed && refreshed?.productName === saved.name && displayed.productName === saved.name) {
                  displayed.fullUrl = refreshed.fullUrl;
                  this.cdr.markForCheck();
                }
              },
              error: () => { /* The service reports the read error. The saved fields are already applied. */ },
            });
        }
      }

      this.loadFilteredProducts();
      this.cdr.markForCheck();
    });
  }

  openAdvancedStock(product: GameUrlProduct): void {
    const data: AdvancedStockDialogData = {
      gameUrlName: product.gameUrlName || `Product List #${product.gameUrlId}`,
      productId: product.productId,
      gameUrlId: product.gameUrlId,
      productName: product.productName,
      currentStock: product.currentStock,
    };
    this.dialog.open<AdvancedStockDialogComponent, AdvancedStockDialogData, number>(
      AdvancedStockDialogComponent,
      { data, width: 'min(38rem, 96vw)', maxWidth: '96vw', maxHeight: '92dvh', disableClose: true },
    ).afterClosed().pipe(takeUntil(this.destroy$)).subscribe((currentStock) => {
      if (currentStock !== undefined) {
        this.applyCurrentStock(product, currentStock);
      }
    });
  }

  private openAutomatedCheckSetup(productIds: number[] | null): void {
    const source = this.selectedGameUrl;
    const gameId = this.gameIdControl.value;
    if (
      !source ||
      gameId === null ||
      !this.isAutomatedCheckEligible(source) ||
      this.automatedRunActive
    ) {
      return;
    }

    const gameName = this.games.find((x) => x.id === gameId)?.name ?? `Game #${gameId}`;
    const data: ManualCheckSetupDialogData = {
      gameId,
      gameUrlId: source.id,
      gameName,
      gameUrlName: source.name ?? `Product List #${source.id}`,
      gameUrls: this.gameUrlsAll.filter((x) => x.gameId === gameId),
      preselectedPresetId: this.lastPresetByGameUrl.get(source.id),
      runSelection: productIds,
    };

    const setup = this.dialog.open<ManualCheckSetupDialogComponent, ManualCheckSetupDialogData, ManualCheckSetupDialogResult>(
      ManualCheckSetupDialogComponent,
      {
        data,
        width: 'min(76rem, 96vw)',
        maxWidth: '96vw',
        maxHeight: '92vh',
        panelClass: 'manual-check-setup-dialog-panel',
        disableClose: true,
      },
    );
    this.destroy$.pipe(takeUntil(setup.afterClosed())).subscribe(() => setup.close());
    setup.afterClosed().pipe(takeUntil(this.destroy$)).subscribe((result) => {
      if (result === undefined || result.mode !== 'run' || this.selectedGameUrl?.id !== source.id) {
        return;
      }
      const sourcePresetId = result.sourcePresetId ?? result.presetId;
      if (sourcePresetId !== null) {
        this.lastPresetByGameUrl.set(source.id, sourcePresetId);
      }
      this.startAutomatedRun(
        source.id,
        result.presetId,
        result.presetCombination ?? null,
        result.bypassCache,
        productIds,
        result.privateTemplate,
        false,
        result.listingLimit,
        result.savedCombinationId,
      );
    });
  }

  automatedCheckHistoryButtonClicked(): void {
    this.dialog.open<ManualCheckHistoryDialogComponent, object, number>(
      ManualCheckHistoryDialogComponent,
      { data: { isAdmin: this.isAdmin }, width: 'min(76rem, 96vw)', maxWidth: '96vw', maxHeight: '92vh' },
    ).afterClosed().pipe(takeUntil(this.destroy$)).subscribe((runId) => {
      if (runId !== undefined) {
        this.pollAutomatedRun(runId, true);
      }
    });
  }

  get canViewAutomatedResult(): boolean {
    return this.automatedRun !== null && this.isTerminalStatus(this.automatedRun);
  }

  openAutomatedResult(): void {
    const detail = this.automatedRun;
    if (!detail || !this.isTerminalStatus(detail)) {
      return;
    }

    const initialView: ManualCheckTraceView = detail.failedProducts > 0 || detail.status === 'Failed'
      ? 'errors'
      : 'results';
    const data: ManualCheckTraceDialogData = { detail, initialView };
    this.dialog.open<ManualCheckTraceDialogComponent, ManualCheckTraceDialogData>(
      ManualCheckTraceDialogComponent,
      {
        width: 'min(68rem, 96vw)',
        maxWidth: '96vw',
        maxHeight: '92vh',
        data,
      },
    );
  }

  setAutomatedOutcomeFilter(filter: AutomatedOutcomeFilter): void {
    this.automatedOutcomeFilter = filter;
    this.loadFilteredProducts();
    this.cdr.markForCheck();
  }

  isAutomatedCheckEligible(gameUrl: GameUrl | null): boolean {
    return !!gameUrl?.isActive && gameUrl.scrapingModeId === ScrapingModeEnum.ManualBatch;
  }

  getAutomatedMatch(productId: number): ManualCheckProductResult | null {
    return this.automatedMatches.get(productId) ?? null;
  }

  getAutomatedProductError(productId: number): ManualCheckProductError | null {
    return this.automatedProductErrors.get(productId) ?? null;
  }

  getAutomatedSteamApiResult(productId: number): ManualCheckProductTrace | null {
    if (!this.isAdmin) {
      return null;
    }
    const trace = this.automatedProductTraces.get(productId);
    return trace?.steamApiResultJson ? trace : null;
  }

  getAutomatedPriceTrace(productId: number): ManualCheckProductTrace | null {
    const trace = this.automatedProductTraces.get(productId);
    return trace?.lowestCheckedPriceMinorUnits == null ? null : trace;
  }

  canInspectAutomatedListings(productId: number): boolean {
    return this.automatedProductTraces.get(productId)?.matchEvaluated === true || !!this.getAutomatedMatch(productId);
  }

  openAutomatedMatches(productId: number): void {
    const match = this.getAutomatedMatch(productId);
    const trace = this.automatedProductTraces.get(productId) ?? null;
    if (!trace?.matchEvaluated && !match) {
      return;
    }

    const data: ManualCheckMatchesDialogData = {
      productName: trace?.productName || match?.productName || 'Product result',
      isAdmin: this.isAdmin,
      match,
      criteria: this.automatedRun?.setup.criteria ?? [],
      trace,
    };
    this.dialog.open<ManualCheckMatchesDialogComponent, ManualCheckMatchesDialogData>(
      ManualCheckMatchesDialogComponent,
      {
        data,
        width: 'min(48rem, 96vw)',
        maxWidth: '96vw',
        maxHeight: '92vh',
      },
    );
  }

  formatAutomatedPrice(trace: ManualCheckProductTrace): string {
    return this.formatPriceMinorUnits(
      trace.lowestCheckedPriceMinorUnits,
      trace.priceCurrencyCode,
    );
  }

  private formatPriceMinorUnits(
    priceMinorUnits: number | null | undefined,
    currencyCode: string | null | undefined,
  ): string {
    if (priceMinorUnits == null) {
      return 'Price unavailable';
    }

    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currencyCode || 'EUR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(priceMinorUnits / 100);
  }

  openAutomatedSteamApiResult(productId: number): void {
    const trace = this.getAutomatedSteamApiResult(productId);
    if (!trace) {
      return;
    }

    this.dialog.open(ManualCheckSteamResultDialogComponent, {
      width: '64rem',
      maxWidth: '96vw',
      maxHeight: '90vh',
      data: trace,
    });
  }

  getAutomatedProductOutcome(
    productId: number,
  ): 'Pending' | 'Matched' | 'No match' | 'Failed' | null {
    if (this.automatedProductErrors.has(productId)) {
      return 'Failed';
    }

    if (this.automatedMatches.has(productId)) {
      return 'Matched';
    }

    if (!this.automatedTargetProductIds.has(productId)) {
      return null;
    }

    const trace = this.automatedProductTraces.get(productId);
    return trace?.matchEvaluated ? 'No match' : 'Pending';
  }

  toggleRunSkip(product: GameUrlProduct): void {
    const restoring = this.skippedThisRun().has(product.productId);
    const run = this.automatedRun;
    if (!run || !this.automatedRunActive || this.skippingProduct() !== null ||
        (!restoring && this.getAutomatedProductOutcome(product.productId) !== 'Pending')) {
      return;
    }

    this.skippingProduct.set(product.productId);
    const request = restoring
      ? this.manualCheckService.requeue(run.id, false, run.gameUrlId, product.productId)
      : this.manualCheckService.skip(run.id, false, run.gameUrlId, product.productId, false);
    request.pipe(
      takeUntil(this.automatedRunStop$),
      takeUntil(this.destroy$),
      finalize(() => this.skippingProduct.set(null)),
    ).subscribe({
      next: () => restoring ? this.clearSkip(product.productId) : this.markSkipped(product.productId),
      error: error => {
        this.automatedCheckWarning = error.status === 409
          ? 'This product has already started or finished.'
          : 'Unable to update this product in the queue. Try again.';
        this.cdr.markForCheck();
      },
    });
  }

  clearSkip(productId: number): void {
    const ids = new Set(this.skippedThisRun());
    ids.delete(productId);
    this.skippedThisRun.set(ids);
  }

  markSkipped(productId: number): void {
    this.skippedThisRun.update(ids => new Set(ids).add(productId));
  }

  get selectedProductCount(): number {
    return this.selectedProductIds.size;
  }

  get selectedVisibleProductCount(): number {
    return this.productsFiltered.filter((product) =>
      this.selectedProductIds.has(product.productId),
    ).length;
  }

  get areAllFilteredProductsSelected(): boolean {
    const selectableProducts = this.productsFiltered.filter(
      (product) => !this.isProductRemoved(product.productId) && !this.isProductRelationUpdating(product.productId),
    );
    return selectableProducts.length > 0 &&
      selectableProducts.every((product) => this.selectedProductIds.has(product.productId));
  }

  get areSomeFilteredProductsSelected(): boolean {
    const selectableProductCount = this.productsFiltered.filter(
      (product) => !this.isProductRemoved(product.productId) && !this.isProductRelationUpdating(product.productId),
    ).length;
    const selectedCount = this.productsFiltered.filter(
      (product) => !this.isProductRemoved(product.productId) &&
        !this.isProductRelationUpdating(product.productId) &&
        this.selectedProductIds.has(product.productId),
    ).length;
    return selectedCount > 0 && selectedCount < selectableProductCount;
  }

  isProductSelected(productId: number): boolean {
    return this.selectedProductIds.has(productId);
  }

  isProductRemoved(productId: number): boolean {
    return this.removedProductIds.has(productId);
  }

  isProductRelationUpdating(productId: number): boolean {
    return this.productRelationUpdatingIds.has(productId);
  }

  toggleGameUrlProduct(product: GameUrlProduct): void {
    if (!this.isAdmin) {
      return;
    }
    const gameUrlId = this.selectedGameUrl?.id;
    if (gameUrlId !== product.gameUrlId || this.isProductRelationUpdating(product.productId)) {
      return;
    }

    const isRemoved = this.isProductRemoved(product.productId);
    this.productRelationError = '';
    this.productRelationUpdatingIds.add(product.productId);
    this.cdr.markForCheck();

    this.gameUrlProductService.bulkUpdate(
      gameUrlId,
      isRemoved ? [product.productId] : [],
      isRemoved ? [] : [product.productId],
    ).pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        this.productRelationUpdatingIds.delete(product.productId);
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: () => {
        if (this.selectedGameUrl?.id !== gameUrlId) {
          return;
        }

        if (isRemoved) {
          this.removedProductIds.delete(product.productId);
        } else {
          this.removedProductIds.add(product.productId);
          this.selectedProductIds.delete(product.productId);
        }
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      },
      error: (error) => {
        if (this.selectedGameUrl?.id === gameUrlId) {
          this.productRelationError = this.getRequestError(
            error,
            'Unable to update the Product List product.',
          );
          this.cdr.markForCheck();
        }
      },
    });
  }

  removeSelectedProductsFromGameUrl(): void {
    if (!this.isAdmin) {
      return;
    }
    const gameUrlId = this.selectedGameUrl?.id;
    if (gameUrlId === undefined || this.productRelationUpdatingIds.size > 0) {
      return;
    }

    const productIds = this.products
      .filter((product) =>
        product.gameUrlId === gameUrlId &&
        this.selectedProductIds.has(product.productId) &&
        !this.isProductRemoved(product.productId))
      .map((product) => product.productId);
    if (productIds.length === 0) {
      return;
    }

    this.productRelationError = '';
    for (const productId of productIds) {
      this.productRelationUpdatingIds.add(productId);
    }
    this.cdr.markForCheck();

    this.gameUrlProductService.bulkUpdate(gameUrlId, [], productIds).pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        for (const productId of productIds) {
          this.productRelationUpdatingIds.delete(productId);
        }
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: () => {
        if (this.selectedGameUrl?.id !== gameUrlId) {
          return;
        }

        for (const productId of productIds) {
          this.removedProductIds.add(productId);
          this.selectedProductIds.delete(productId);
        }
        this.loadFilteredProducts();
        this.cdr.markForCheck();
      },
      error: (error) => {
        if (this.selectedGameUrl?.id === gameUrlId) {
          this.productRelationError = this.getRequestError(
            error,
            'Unable to remove the selected products from the Product List.',
          );
          this.cdr.markForCheck();
        }
      },
    });
  }

  setProductSelected(productId: number, selected: boolean, shiftKey = false): void {
    if (this.isProductRemoved(productId) || this.isProductRelationUpdating(productId)) {
      return;
    }

    this.clearProductPreview();
    const anchorIndex = this.productsFiltered.findIndex(product => product.productId === this.productSelectionAnchor);
    const endpointIndex = this.productsFiltered.findIndex(product => product.productId === productId);
    const hasRange = shiftKey && anchorIndex >= 0 && endpointIndex >= 0;
    const productIds = hasRange
      ? this.productsFiltered.slice(Math.min(anchorIndex, endpointIndex), Math.max(anchorIndex, endpointIndex) + 1)
          .map(product => product.productId)
      : [productId];

    for (const id of productIds) {
      if (selected && !this.isProductRemoved(id) && !this.isProductRelationUpdating(id)) {
        this.selectedProductIds.add(id);
      } else {
        this.selectedProductIds.delete(id);
      }
    }
    if (!hasRange) {
      this.productSelectionAnchor = productId;
    }
    this.cdr.markForCheck();
  }

  setPageSelected(): void {
    this.setFilteredProductsSelected(true, this.pageProducts);
  }

  setFilteredProductsSelected(selected: boolean, products = this.productsFiltered): void {
    this.clearProductPreview();
    this.productSelectionAnchor = null;
    for (const product of products) {
      if (selected && !this.isProductRemoved(product.productId) && !this.isProductRelationUpdating(product.productId)) {
        this.selectedProductIds.add(product.productId);
      } else {
        this.selectedProductIds.delete(product.productId);
      }
    }
    this.cdr.markForCheck();
  }

  get canPauseAutomatedRun(): boolean {
    return this.automatedRun?.status === 'Queued' || this.automatedRun?.status === 'Running';
  }

  get canContinueAutomatedRun(): boolean {
    return this.automatedRun?.status === 'Paused';
  }

  get isAutomatedListingLimitValid(): boolean {
    return this.automatedListingLimitDraft !== null
      && Number.isInteger(this.automatedListingLimitDraft)
      && this.automatedListingLimitDraft > 0;
  }

  setAutomatedListingLimitDraft(value: number | null): void {
    this.automatedListingLimitDraft = value;
    this.automatedListingLimitDirty = value !== this.automatedRun?.setup.listingLimit;
    this.automatedCheckError = '';
  }

  applyAutomatedListingLimit(): void {
    const runId = this.automatedRunId;
    const listingLimit = this.automatedListingLimitDraft;
    if (
      runId === null ||
      (!this.canContinueAutomatedRun && this.automatedRun?.status !== 'Running') ||
      !this.automatedListingLimitDirty ||
      !this.isAutomatedListingLimitValid ||
      this.automatedListingLimitPending
    ) {
      return;
    }

    this.automatedListingLimitPending = true;
    this.automatedCheckError = '';
    this.manualCheckService.updateListingLimit(runId, listingLimit!)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.automatedListingLimitPending = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (run) => {
          if (this.automatedRunId !== runId) return;
          this.automatedRun = run;
          this.automatedListingLimitDraft = run.setup.listingLimit;
          this.automatedListingLimitDirty = false;
          this.applyAutomatedRun(run);
          this.cdr.markForCheck();
        },
        error: (error) => {
          if (this.automatedRunId !== runId) return;
          if (error.status === 409) {
            this.manualCheckService.getRun(runId).pipe(takeUntil(this.destroy$)).subscribe({
              next: run => {
                if (this.automatedRunId !== runId) return;
                this.automatedRun = run;
                this.applyAutomatedRun(run);
                this.cdr.markForCheck();
              },
              error: () => this.cdr.markForCheck(),
            });
          }
          this.automatedCheckError = this.getRequestError(error, 'Unable to update the listings limit.');
          this.cdr.markForCheck();
        },
      });
  }

  pauseAutomatedRun(): void {
    const runId = this.automatedRunId;
    if (runId === null || !this.canPauseAutomatedRun || this.automatedPausePending) {
      return;
    }

    this.automatedPausePending = true;
    this.automatedCheckError = '';
    this.manualCheckService.pauseRun(runId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.automatedPausePending = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (run) => {
          this.automatedRun = run;
          this.applyAutomatedRun(run);
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.automatedCheckError = this.getRequestError(error, 'Unable to pause the automated check.');
          this.cdr.markForCheck();
        },
      });
  }

  continueAutomatedRun(): void {
    const runId = this.automatedRunId;
    if (
      runId === null ||
      !this.canContinueAutomatedRun ||
      this.automatedContinuePending ||
      this.automatedListingLimitPending ||
      this.automatedListingLimitDirty ||
      !this.isAutomatedListingLimitValid
      || this.automationUnavailable
    ) {
      return;
    }

    this.automatedContinuePending = true;
    this.automatedCheckError = '';
    this.manualCheckService.continueRun(runId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.automatedContinuePending = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (accepted) => {
          if (this.automatedRun) {
            this.automatedRun = { ...this.automatedRun, ...accepted.run };
          }
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.automatedCheckError = this.getRequestError(error, 'Unable to continue the automated check.');
          this.cdr.markForCheck();
        },
      });
  }

  cancelAutomatedRun(): void {
    const runId = this.automatedRunId;
    if (runId === null || !this.automatedRunActive || this.automatedCancelPending) {
      return;
    }

    this.automatedCancelPending = true;
    this.automatedCheckError = '';
    this.cdr.markForCheck();

    this.manualCheckService.cancelRun(runId)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.automatedCancelPending = false;
          this.cdr.markForCheck();
        }),
      )
      .subscribe({
        next: (run) => {
          this.automatedRunStop$.next();
          this.automatedRun = run;
          this.applyAutomatedRun(run);
          this.cdr.markForCheck();
        },
        error: (error) => {
          this.automatedCheckError = this.getRequestError(error, 'Unable to cancel the automated check.');
          this.cdr.markForCheck();
        },
      });
  }


  openSelectedProductsButtonClicked(): void {
    if (this.selectedVisibleProductCount > 0) {
      this.manualCheckService.recordOpen('selection');
    }
    this.openTrustedUrls(
      this.productsFiltered
        .filter((product) => this.selectedProductIds.has(product.productId))
        .map((product) => this.getProductListingUrl(product)),
    );
  }

  startBatchButtonClicked(): void {
    this.manualCheckService.recordOpen('batch');
    const currentIndex = this.normalizedCurrentIndex();
    const batchSize = this.normalizedBatchSize();
    const toItem = currentIndex + batchSize;

    this.currentIndex = currentIndex;
    this.batchSize = batchSize;

    const selectedGameUrl = this.selectedGameUrl;
    if (this.isBatchMode(selectedGameUrl)) {
      for (let itemIndex = currentIndex; itemIndex < toItem; itemIndex++) {
        const url = (selectedGameUrl?.partialUrl ?? '').replace(
          '{0}',
          String(itemIndex),
        );

        const result = this.externalLinkDisclosure.openTrustedUrl(
          openableSteamUrl(url, this.openInSteamMode),
          '/manual-checks',
        );
        if (result === 'needs-disclosure') {
          break;
        }
      }
    } else {
      for (let itemIndex = currentIndex; itemIndex < toItem; itemIndex++) {
        const productIndex = itemIndex - 1;
        if (productIndex < 0 || productIndex >= this.productsFiltered.length) {
          break;
        }

        const result = this.externalLinkDisclosure.openTrustedUrl(
          openableSteamUrl(
            this.getProductListingUrl(this.productsFiltered[productIndex]),
            this.openInSteamMode,
          ),
          '/manual-checks',
        );
        if (result === 'needs-disclosure') {
          break;
        }
      }
    }

    this.cdr.markForCheck();
  }

  runPreviousBatchButtonClicked(): void {
    this.currentIndex = Math.max(
      1,
      this.normalizedCurrentIndex() - this.normalizedBatchSize(),
    );
    this.startBatchButtonClicked();
  }

  runNextBatchButtonClicked(): void {
    this.currentIndex =
      this.normalizedCurrentIndex() + this.normalizedBatchSize();
    this.startBatchButtonClicked();
  }

  clearBatchButtonClicked(): void {
    this.currentIndex = 1;
    this.batchSize = 1;
    this.cdr.markForCheck();
  }

  private normalizedCurrentIndex(): number {
    if (this.currentIndex === null || !Number.isFinite(this.currentIndex)) {
      return 1;
    }

    return Math.max(1, Math.trunc(this.currentIndex));
  }

  private normalizedBatchSize(): number {
    if (this.batchSize === null || !Number.isFinite(this.batchSize)) {
      return 1;
    }

    return Math.min(5, Math.max(1, Math.trunc(this.batchSize)));
  }

  getProductListingUrl(product: GameUrlProduct): string {
    const trace = this.automatedProductTraces.get(product.productId);
    if (
      this.automatedRun?.gameUrlId === product.gameUrlId &&
      trace?.productName === product.productName?.trim() &&
      trace?.steamApiResultJson &&
      trace.fullUrl
    ) {
      return trace.fullUrl;
    }

    return product.fullUrl;
  }

  getProductOpenUrl(url: string | null | undefined): string | null {
    return openableSteamUrl(url, this.openInSteamMode);
  }

  getProductResolverUrl(product: GameUrlProduct): string | null {
    const url = this.getProductListingUrl(product);
    if (!url || url !== product.fullUrl || !steamMarketListingAppId(url)) {
      return null;
    }

    const params = new URLSearchParams({ url });
    if (this.openInSteamMode) {
      params.set('steam', '1');
    }

    return `/manual-checks/open-listing?${params}`;
  }

  getProductOpenTooltip(url: string | null | undefined): string {
    const openUrl = this.getProductOpenUrl(url);
    if (!openUrl) {
      return 'Missing URL';
    }

    const warning = externalUrlWarning(openUrl);
    return warning ? `${warning} Destination: ${openUrl}` : openUrl;
  }

  clearFiltersButtonClicked(): void {
    this.favoritesOnly = false;
    this.searchByNameFilterControl.setValue('', { emitEvent: false });
    this.searchByRatingFilterControl.setValue(null, { emitEvent: false });
    this.searchByStockFilterControl.setValue(null, { emitEvent: false });
    this.stockStateFilterControl.setValue('all', { emitEvent: false });
    this.productSortControl.setValue('default', { emitEvent: false });
    this.automatedOutcomeFilter = 'All';

    this.tagsFilter = [];

    const gameId = this.gameIdControl.value;
    this.gameTagsFilter =
      gameId === null ? [] : this.gameTagsAll.filter((t) => t.gameId === gameId);

    this.tagSelectControl.setValue(null, { emitEvent: false });
    if (this.gameTagsFilter.length) {
      this.tagSelectControl.enable({ emitEvent: false });
    } else {
      this.tagSelectControl.disable({ emitEvent: false });
    }

    this.loadFilteredProducts();
    this.cdr.markForCheck();
  }

  removeFilter(value: string): void {
    this.tagsFilter = this.tagsFilter.filter((f) => f !== value);

    const filters = new Set(this.tagsFilter);
    this.gameTagsFilter = this.gameTagsAll.filter(
      (tag) =>
        tag.gameId === this.gameIdControl.value &&
        (tag.name === null || !filters.has(tag.name.toLowerCase())),
    );

    if (this.gameTagsFilter.length) {
      this.tagSelectControl.enable({ emitEvent: false });
    } else {
      this.tagSelectControl.disable({ emitEvent: false });
    }

    this.loadFilteredProducts();
    this.cdr.markForCheck();
  }

  private onTagSelectedFromSelect(tag: Tag): void {
    if (!tag.name) {
      this.tagSelectControl.setValue(null, { emitEvent: false });
      return;
    }

    const tagName = tag.name.toLowerCase();
    if (!this.tagsFilter.includes(tagName)) {
      this.tagsFilter.push(tagName);
    }

    this.gameTagsFilter = this.gameTagsFilter.filter((t) => t.id !== tag.id);

    this.tagSelectControl.setValue(null, { emitEvent: false });

    if (this.gameTagsFilter.length) {
      this.tagSelectControl.enable({ emitEvent: false });
    } else {
      this.tagSelectControl.disable({ emitEvent: false });
    }

    this.loadFilteredProducts();
    this.cdr.markForCheck();
  }

  private openTrustedUrls(urls: readonly (string | null | undefined)[]): void {
    let missing = false;

    for (const url of urls) {
      const result = this.externalLinkDisclosure.openTrustedUrl(
        openableSteamUrl(url, this.openInSteamMode),
        '/manual-checks',
      );

      if (result === 'blocked') {
        missing = true;
        continue;
      }

      if (result === 'needs-disclosure') {
        break;
      }
    }

    if (missing) {
      alert('Some links were not opened because they do not include a destination.');
    }
  }

  trackByProductId(_: number, product: GameUrlProduct): number {
    return product.productId;
  }

  isBatchMode(gameUrl: GameUrl | null): boolean {
    return (
      gameUrl?.scrapingModeId === ScrapingModeEnum.Batch ||
      gameUrl?.scrapingModeId === ScrapingModeEnum.PixelBatch
    );
  }

  private loadGames(): void {
    this.gameService
      .getAll()
      .pipe(takeUntil(this.destroy$))
      .subscribe((games) => {
        this.games = games.filter((game) => game.isActive);
        this.games$.next(this.games);
        this.cdr.markForCheck();
      });
  }

  private loadGameUrls(): void {
    this.gameUrlService
      .getAll()
      .pipe(takeUntil(this.destroy$))
      .subscribe((urls) => {
        this.gameUrlsAll = urls
          .filter((url) => url.isActive)
          .filter((url) => url.scrapingModeId === ScrapingModeEnum.ManualBatch);

        this.updateSourceOptions(this.gameIdControl.value);
      });
  }

  private loadGameTags(): void {
    this.tagsService
      .getAll()
      .pipe(takeUntil(this.destroy$))
      .subscribe((tags) => {
        this.gameTagsAll = tags.filter((tag) => tag.isActive);
        this.updateSourceOptions(this.gameIdControl.value);
      });
  }

  private applySourceFilters(gameId: number | null): void {
    this.tagsFilter = [];
    this.tagSelectControl.setValue(null, { emitEvent: false });

    this.gameUrlIdControl.setValue(null);
    this.updateSourceOptions(gameId);

    this.products = [];
    this.productsFiltered = [];
    this.resetProductRelationState();
    this.clearProductSelection();
    this.resetAutomatedCheck();

    this.cdr.markForCheck();
  }

  private updateSourceOptions(gameId: number | null): void {
    const selectedGameUrlId = this.gameUrlIdControl.value;
    const urls = this.gameUrlsAll.filter(url => url.gameId === gameId);
    this.gameUrlsFiltered$.next(urls);
    this.selectedGameUrl = urls.find((url) => url.id === selectedGameUrlId) ?? null;

    this.gameTagsFilter = this.gameTagsAll.filter((tag) => tag.gameId === gameId);

    if (this.gameTagsFilter.length) {
      this.tagSelectControl.enable({ emitEvent: false });
    } else {
      this.tagSelectControl.disable({ emitEvent: false });
    }

    this.cdr.markForCheck();
  }

  private loadFilteredProducts(preservePosition = false): void {
    if (!preservePosition) {
      this.endDrag();
      this.pageStart = 0;
      this.clearProductPreview();
      this.productSelectionAnchor = null;
    }
    const nameFilter = (this.searchByNameFilterControl.value ?? '').toLowerCase();
    const tagFilters = this.tagsFilter.map((t) => t.toLowerCase());
    const ratingFilter = this.searchByRatingFilterControl.value;
    const exactStockFilter = this.searchByStockFilterControl.value;
    const stockStateFilter = this.stockStateFilterControl.value;

    const eligible = this.products.filter(row => row.isActive && !this.isProductRemoved(row.productId));
    this.allProductCount = eligible.length;
    this.favoriteCount = eligible.filter(row => row.isFavorite).length;
    const filtered = this.products.filter((product) => {
      if (this.favoritesOnly && (!product.isFavorite || !product.isActive || this.isProductRemoved(product.productId))) {
        return false;
      }
      const productName = (product.productName ?? '').toLowerCase();
      const productRating = product.communityAverage ?? null;

      const matchesName = !nameFilter || productName.includes(nameFilter);

      const matchesRating =
        ratingFilter === null ||
        ratingFilter === undefined ||
        (productRating !== null && productRating >= ratingFilter);

      const matchesTags =
        tagFilters.length === 0 ||
        tagFilters.every((filter) =>
          product.tags?.some((tag) => tag.toLowerCase().includes(filter)),
        );

      const matchesAutomatedResult = this.automatedOutcomeFilter === 'All' ||
        this.getAutomatedProductOutcome(product.productId) === this.automatedOutcomeFilter;

      const matchesExactStock = exactStockFilter === null || product.currentStock === exactStockFilter;
      const matchesStockState = stockStateFilter === 'all' ||
        (stockStateFilter === 'negative' && product.currentStock < 0) ||
        (stockStateFilter === 'zero' && product.currentStock === 0) ||
        (stockStateFilter === 'positive' && product.currentStock > 0);

      return matchesName && matchesRating && matchesTags && matchesAutomatedResult &&
        matchesExactStock && matchesStockState;
    });

    if (this.selectedProductIds.size > 0) {
      const visibleIds = new Set(filtered.map(row => row.productId));
      for (const id of this.selectedProductIds) {
        if (!visibleIds.has(id)) {
          this.selectedProductIds.delete(id);
        }
      }
    }

    const productSort = this.productSortControl.value;
    this.productsFiltered = productSort === 'default'
      ? filtered
      : [...filtered].sort((left, right) => {
          let comparison = 0;
          if (productSort === 'price-ascending' || productSort === 'price-descending') {
            const leftPrice = this.getAutomatedPriceTrace(left.productId)?.lowestCheckedPriceMinorUnits ?? null;
            const rightPrice = this.getAutomatedPriceTrace(right.productId)?.lowestCheckedPriceMinorUnits ?? null;

            if (leftPrice === null && rightPrice !== null) { return 1; }
            if (leftPrice !== null && rightPrice === null) { return -1; }
            if (leftPrice !== null && rightPrice !== null) {
              comparison = productSort === 'price-ascending'
                ? leftPrice - rightPrice
                : rightPrice - leftPrice;
            }
          } else if (productSort === 'stock-ascending' || productSort === 'stock-descending') {
            comparison = productSort === 'stock-ascending'
              ? left.currentStock - right.currentStock
              : right.currentStock - left.currentStock;
          } else {
            comparison = productSort === 'name-ascending'
              ? (left.productName ?? '').localeCompare(right.productName ?? '')
              : (right.productName ?? '').localeCompare(left.productName ?? '');
          }

          if (comparison !== 0) { return comparison; }

          const nameComparison = (left.productName ?? '').localeCompare(right.productName ?? '');
          return nameComparison !== 0 ? nameComparison : left.productId - right.productId;
        });
  }

  private updateProductStock(
    product: GameUrlProduct,
    operation: Observable<GameUrlProductCurrentStock>,
  ): void {
    const productId = product.productId;
    this.stockUpdatingProductIds.add(productId);
    this.cdr.markForCheck();
    operation.pipe(
      takeUntil(this.destroy$),
      finalize(() => {
        this.stockUpdatingProductIds.delete(productId);
        this.cdr.markForCheck();
      }),
    ).subscribe({
      next: (result) => this.applyCurrentStock(product, result.currentStock),
    });
  }

  private applyCurrentStock(source: GameUrlProduct, currentStock: number): void {
    const product = this.products.find((candidate) =>
      candidate.productId === source.productId && candidate.gameUrlId === source.gameUrlId);
    if (!product) { return; }

    product.currentStock = currentStock;
    this.loadFilteredProducts();
    this.cdr.markForCheck();
  }

  private loadProductsGrid(gameUrlId: number): void {
    this.endDrag();
    const revision = ++this.gridRevision;
    this.cancelGridLoad.next();
    this.gridLoading = true;
    this.gameUrlProductService
      .existsByGameUrl(gameUrlId)
      .pipe(takeUntil(this.destroy$), takeUntil(this.cancelGridLoad), finalize(() => {
        if (revision === this.gridRevision) {
          this.gridLoading = false;
          this.cdr.markForCheck();
        }
      }))
      .subscribe({
        next: (products) => {
          if (revision !== this.gridRevision || this.selectedGameUrl?.id !== gameUrlId) {
            return;
          }

          const activeProducts = products.filter((product) => product.isActive === true);
          const activeProductIds = new Set(activeProducts.map((product) => product.productId));
          const removedProducts = this.products.filter((product) =>
            product.gameUrlId === gameUrlId &&
            this.isProductRemoved(product.productId) &&
            !activeProductIds.has(product.productId));
          this.products = [...activeProducts, ...removedProducts];
          this.clearProductSelection();
          this.loadFilteredProducts();
          this.cdr.markForCheck();
        },
        error: (error) => {
          if (revision !== this.gridRevision || this.selectedGameUrl?.id !== gameUrlId) { return; }
          this.automatedCheckWarning = this.getRequestError(
            error,
            'Unable to load products. Try again.',
          );
          this.cdr.markForCheck();
        },
      });
  }

  private startAutomatedRun(
    gameUrlId: number,
    presetId: number | null,
    presetCombination: ManualCheckPresetCombinationWrite | null,
    bypassCache: boolean,
    productIds: number[] | null,
    privateTemplate: import('../../models').AutomaticQueuePrivateTemplate | null = null,
    favoritesOnly = false,
    listingLimit?: number,
    savedCombinationId?: number,
  ): void {
    if (this.automationUnavailable) {
      this.automatedCheckError = this.automationBlockReason;
      this.automationService.refreshUsage();
      this.cdr.markForCheck();
      return;
    }
    if (productIds?.length) {
      this.manualCheckService.exclusions(gameUrlId).pipe(takeUntil(this.destroy$)).subscribe({
        next: excluded => {
          const omitted = new Set(excluded);
          const count = productIds.filter(id => omitted.has(id)).length;
          const checkOnce = count > 0 && window.confirm(
            `Check ${count} excluded product(s) once? Cancel keeps them excluded and checks the rest.`);
          const eligible = checkOnce ? productIds : productIds.filter(id => !omitted.has(id));
          if (eligible.length) {
            this.submitAutomatedRun(gameUrlId, presetId, presetCombination, bypassCache, eligible, privateTemplate, favoritesOnly, checkOnce, listingLimit, savedCombinationId);
          } else {
            this.automatedCheckWarning = 'All selected products are excluded.';
            this.cdr.markForCheck();
          }
        },
        error: () => {
          this.automatedCheckError = 'Could not load exclusions. Try again.';
          this.cdr.markForCheck();
        },
      });
      return;
    }
    this.submitAutomatedRun(gameUrlId, presetId, presetCombination, bypassCache, productIds, privateTemplate, favoritesOnly, false, listingLimit, savedCombinationId);
  }

  private submitAutomatedRun(
    gameUrlId: number, presetId: number | null, presetCombination: ManualCheckPresetCombinationWrite | null,
    bypassCache: boolean, productIds: number[] | null,
    privateTemplate: import('../../models').AutomaticQueuePrivateTemplate | null,
    favoritesOnly: boolean, checkExcludedOnce: boolean, listingLimit?: number, savedCombinationId?: number,
  ): void {
    this.discardRemovedProducts();
    this.resetAutomatedCheck();
    if (this.products.length === 0) {
      this.loadProductsGrid(gameUrlId);
    }
    this.automatedRunActive = true;
    this.cdr.markForCheck();

    this.manualCheckService.createRun({ gameUrlId, presetId, presetCombination, ...(listingLimit != null ? { listingLimit } : {}),
      ...(savedCombinationId != null ? { savedCombinationId } : {}), ...(checkExcludedOnce ? { checkExcludedOnce } : {}),
      ...(favoritesOnly ? { favoritesOnly: true } : {}),
      ...(privateTemplate ? { privateTemplate } : {}), bypassCache, productIds })
      .pipe(
        takeUntil(this.automatedRunStop$),
        takeUntil(this.destroy$),
      )
      .subscribe({
        next: (accepted) => this.pollAutomatedRun(accepted.runId),
        error: (error) => {
          this.automatedRunActive = false;
          this.automatedCheckError = this.getRequestError(error, 'Unable to start the automated check.');
          this.cdr.markForCheck();
        },
      });
  }

  private pollAutomatedRun(runId: number, refreshCurrentStock = false): void {
    this.resetAutomatedCheck();
    this.automatedRunId = runId;
    this.automatedRunActive = true;
    this.cdr.markForCheck();

    timer(0, 2000).pipe(
      exhaustMap(() => this.manualCheckService.getRun(runId)),
      concatMap((run, index) => refreshCurrentStock && index === 0
        ? this.gameUrlProductService.existsByGameUrl(run.gameUrlId).pipe(
          map((currentProducts) => ({ run, currentProducts })),
        )
        : of({ run, currentProducts: null })),
      takeUntil(this.automatedRunStop$),
      takeUntil(this.destroy$),
      takeWhile(({ run }) => !this.isTerminalStatus(run), true),
      finalize(() => this.cdr.markForCheck()),
    ).subscribe({
      next: ({ run, currentProducts }) => {
        if (currentProducts !== null) {
          const previousGameUrlId = this.gameUrlIdControl.value;
          if (previousGameUrlId !== run.gameUrlId) {
            if (previousGameUrlId !== null) {
              this.products = [];
            }
            this.tagsFilter = [];
            this.tagSelectControl.setValue(null, { emitEvent: false });
            this.clearBatchButtonClicked();
            this.resetProductRelationState();
            this.clearProductSelection();
          }
          this.gameIdControl.setValue(run.gameId, { emitEvent: false });
          this.gameUrlIdControl.setValue(run.gameUrlId, { emitEvent: false });
          this.refreshExclusions(run.gameUrlId);
          this.updateSourceOptions(run.gameId);
        }
        this.automatedRun = run;
        this.applyAutomatedRun(run, currentProducts);
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.automatedRunActive = false;
        this.automatedCheckError = this.getRequestError(error, 'Unable to retrieve automated-check progress.');
        this.cdr.markForCheck();
      },
    });
  }

  private applyAutomatedRun(
    run: ManualCheckRunDetail,
    currentProducts: GameUrlProduct[] | null = null,
  ): void {
    const isTerminal = this.isTerminalStatus(run);
    if (isTerminal) {
      this.automationService.refreshUsage();
    }
    this.automatedRunActive = !isTerminal;
    this.hasAutomatedCheckResult = isTerminal;
    if (!this.automatedListingLimitDirty || (run.status !== 'Paused' && run.status !== 'Running')) {
      this.automatedListingLimitDraft = run.setup.listingLimit;
      this.automatedListingLimitDirty = false;
    }

    if (
      run.setup.products.length > 0 &&
      ((this.products.length === 0 && this.automatedTargetProductIds.size === 0) ||
        this.products.some((product) => product.gameUrlId !== run.gameUrlId))
    ) {
      this.products = run.setup.products.map((product) => ({
        ...product,
        isActive: true,
        currentStock: 0,
      }));
      this.clearProductSelection();
    }

    if (currentProducts !== null) {
      const currentById = new Map(
        currentProducts.map((product) => [product.productId, product]),
      );
      this.products = this.products.filter((product) =>
        this.isAdmin || currentById.get(product.productId)?.isActive === true,
      ).map((product) => {
        const current = currentById.get(product.productId);
        return { ...product, currentStock: current?.currentStock ?? 0, isFavorite: !!current?.isFavorite,
          communityAverage: current?.communityAverage ?? null, voteCount: current?.voteCount ?? 0,
          myScore: current?.myScore ?? null,
          isActive: current?.isActive ?? false };
      });
      for (const id of this.selectedProductIds) {
        if (!currentById.get(id)?.isActive) {
          this.selectedProductIds.delete(id);
        }
      }
    }

    this.automatedMatches.clear();
    this.automatedProductTraces.clear();
    this.automatedProductErrors.clear();
    this.automatedTargetProductIds.clear();

    for (const product of run.setup.products) {
      this.automatedTargetProductIds.add(product.productId);
    }

    for (const match of run.results.matches) {
      this.automatedMatches.set(match.productId, match);
    }

    for (const trace of run.results.productTraces) {
      this.automatedProductTraces.set(trace.productId, trace);
    }

    for (const error of run.results.errors) {
      this.automatedProductErrors.set(error.productId, error);
    }

    // Progress polling must not interrupt a pointer gesture or reset the current page.
    // A changed target list invalidates the drag's original product positions.
    const sameOrder = this.products.length === this.productsFiltered.length &&
      this.products.every((product, index) => product.productId === this.productsFiltered[index].productId);
    this.loadFilteredProducts(sameOrder && this.canMove);

    if (!isTerminal) {
      return;
    }

    if (run.status === 'CompletedWithErrors') {
      this.automatedCheckWarning = (this.isAdmin ? run.errorText : null)
        || `${run.failedProducts} product page(s) failed. Partial matches are shown.`;
    } else if (run.status === 'Failed') {
      this.automatedCheckError = (this.isAdmin ? run.errorText : null) || 'The automated check failed.';
    } else if (run.status === 'Canceled') {
      this.automatedCheckWarning = (this.isAdmin ? run.errorText : null) || 'The automated check was canceled.';
    }
  }

  private resetAutomatedCheck(): void {
    this.automatedRunStop$.next();
    this.skippedThisRun.set(new Set());
    this.automatedRun = null;
    this.automatedRunId = null;
    this.automatedRunActive = false;
    this.automatedCancelPending = false;
    this.automatedPausePending = false;
    this.automatedContinuePending = false;
    this.automatedListingLimitDraft = null;
    this.automatedListingLimitDirty = false;
    this.automatedListingLimitPending = false;
    this.hasAutomatedCheckResult = false;
    this.automatedOutcomeFilter = 'All';
    this.automatedCheckWarning = '';
    this.automatedCheckError = '';
    this.automatedMatches.clear();
    this.automatedProductTraces.clear();
    this.automatedProductErrors.clear();
    this.automatedTargetProductIds.clear();
  }

  private isTerminalStatus(run: ManualCheckRunDetail): boolean {
    return run.status === 'Succeeded'
      || run.status === 'CompletedWithErrors'
      || run.status === 'Failed'
      || run.status === 'Canceled';
  }

  private clearProductSelection(): void {
    this.clearProductPreview();
    this.selectedProductIds.clear();
    this.productSelectionAnchor = null;
  }

  private discardRemovedProducts(): void {
    if (this.removedProductIds.size === 0) {
      return;
    }

    this.products = this.products.filter((product) => !this.removedProductIds.has(product.productId));
    for (const productId of this.removedProductIds) {
      this.selectedProductIds.delete(productId);
    }
    this.removedProductIds.clear();
    this.productRelationError = '';
    this.loadFilteredProducts();
  }

  private resetProductRelationState(): void {
    this.removedProductIds.clear();
    this.productRelationError = '';
  }

  private getRequestError(error: unknown, fallback: string): string {
    if (!this.isAdmin) {
      return fallback;
    }
    if (error instanceof HttpErrorResponse) {
      return error.error?.detail ?? error.error?.message ?? fallback;
    }
    return error instanceof Error ? error.message : fallback;
  }
}
