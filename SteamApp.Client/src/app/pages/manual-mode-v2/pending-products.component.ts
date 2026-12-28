import { Component, DestroyRef, OnChanges, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, takeUntil } from 'rxjs';
import { ManualCheckService } from '../../services/manual-check/manual-check.service';

export interface PendingProduct {
  gameUrlId: number;
  gameUrlName: string | null;
  productId: number;
  productName: string;
  excluded: boolean;
  skipped: boolean;
}

@Component({
  selector: 'steam-pending-products',
  standalone: true,
  template: `
    <details (toggle)="toggle($event)">
      <summary>Queue · Pending and skipped</summary>
      <button type="button" title="Reload pending and skipped products" class="button button-small-info" (click)="reload()">Refresh queue</button>
      @if (message()) { <p role="status">{{ message() }}</p> }
      <div class="items">
        @for (item of items(); track item.gameUrlId + '-' + item.productId) {
          <div class="item">
            <span>{{ item.gameUrlName }} · {{ item.productName }}</span>
            @if (item.skipped || (item.gameUrlId === activeListId() && temporarySkip().has(item.productId))) {
              <small>Skipped</small>
              <button type="button" title="Return this product to the queue" class="requeue" (click)="requeue(item)" [disabled]="saving() || item.excluded">Requeue</button>
            } @else if (!item.excluded) {
              <button type="button" title="Skip this product for the rest of this run" (click)="skip(item, false)" [disabled]="saving()">Skip for this run</button>
            }
            @if (item.excluded) {
              <button type="button" title="Allow this product in future runs" (click)="restore(item)" [disabled]="saving()">Remove saved exclusion</button>
            } @else if (!item.skipped) {
              <button type="button" title="Skip this product in this and future runs" (click)="skip(item, true)" [disabled]="saving()">Exclude until restored</button>
            }
          </div>
        } @empty {
          <p>No pending or skipped products.</p>
        }
      </div>
    </details>
  `,
  styles: [`
    details { margin: .75rem 0; min-width: 0; }
    summary { cursor: pointer; font-weight: 600; }
    .items { max-height: 18rem; overflow: auto; }
    .item { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; border-top: 1px solid #e2e8f0; padding: .6rem 0; }
    span { flex: 1 1 12rem; overflow-wrap: anywhere; }
    .item button { padding: .4rem .6rem; color: #075985; border: 1px solid #94a3b8; border-radius: .4rem; }
    .item .requeue { background: #ecfdf5; border-color: #34d399; color: #065f46; }
    .item button:hover { background: #e0f2fe; }
  `],
})
export class PendingProductsComponent implements OnChanges {
  readonly runId = input.required<number>();
  readonly isQueue = input(false);
  readonly progress = input(0);
  readonly activeListId = input<number | null>(null);
  readonly temporarySkip = input<ReadonlySet<number>>(new Set());
  readonly skipped = output<number>();
  readonly requeued = output<number>();
  readonly exclusionsChanged = output<number>();
  readonly items = signal<PendingProduct[]>([]);
  readonly message = signal('');
  readonly saving = signal(false);
  private readonly checks = inject(ManualCheckService);
  private expanded = false;
  private readonly destroyRef = inject(DestroyRef);
  private readonly refresh = new Subject<void>();

  ngOnChanges(): void {
    this.reload();
  }

  toggle(event: Event): void {
    this.expanded = (event.target as HTMLDetailsElement).open;
    this.reload();
  }

  reload(): void {
    this.refresh.next();
    if (!this.expanded) return;
    this.checks.pending(this.runId(), this.isQueue()).pipe(
      takeUntil(this.refresh),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: items => {
        this.items.set(items);
      },
      error: () => this.message.set('Could not refresh pending products.'),
    });
  }

  skip(item: PendingProduct, persistent: boolean): void {
    this.saving.set(true);
    this.checks.skip(this.runId(), this.isQueue(), item.gameUrlId, item.productId, persistent).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        if (persistent) this.exclusionsChanged.emit(item.gameUrlId);
        if (item.gameUrlId === this.activeListId()) this.skipped.emit(item.productId);
        this.finish(persistent ? 'Excluded until restored.' : 'Skipped for this run only.');
      },
      error: error => this.finish(error.status === 409 ? 'This product has already started or finished.' : 'Unable to skip this product.'),
    });
  }

  requeue(item: PendingProduct): void {
    this.saving.set(true);
    this.checks.requeue(this.runId(), this.isQueue(), item.gameUrlId, item.productId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        if (item.gameUrlId === this.activeListId()) {
          this.requeued.emit(item.productId);
        }
        this.finish(this.isQueue()
          ? 'Requeued for remaining checks. Finished blocks stay complete.'
          : 'Requeued at its upcoming position or at the end if its turn passed.');
      },
      error: error => this.finish(error.status === 409
        ? 'The run or selection changed. Review the refreshed queue.'
        : 'Unable to requeue this product.'),
    });
  }

  restore(item: PendingProduct): void {
    this.saving.set(true);
    this.checks.restore(item.gameUrlId, item.productId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.exclusionsChanged.emit(item.gameUrlId);
        this.finish('Saved exclusion removed. Requeue a skipped item to check it in this run.');
      },
      error: () => this.finish('Unable to restore this product.'),
    });
  }

  private finish(message: string): void {
    this.saving.set(false);
    this.message.set(message);
    this.reload();
  }
}
