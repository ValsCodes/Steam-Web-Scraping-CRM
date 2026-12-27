import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { finalize } from 'rxjs';

import { formatDuration } from '../../common';
import { ManualCheckHistoryQuery, ManualCheckRunSummary } from '../../models';
import { ManualCheckService } from '../../services';
import {
  ManualCheckTraceDialogComponent,
  ManualCheckTraceDialogData,
  ManualCheckTraceView,
} from './manual-check-trace-dialog.component';

export interface ManualCheckHistoryDialogData {
  isAdmin?: boolean;
  gameId?: number;
}

@Component({
  selector: 'steam-manual-check-history-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MatDialogModule, MatButtonModule, MatFormFieldModule, MatInputModule, MatPaginatorModule],
  template: `
    <h2 mat-dialog-title>Automated Check History</h2>
    <mat-dialog-content class="manual-check-history">
      <p class="manual-check-history__intro">
        Every run keeps its setup, timestamps, durations, correlation ID, matches, parsed Steam results, and product-level failure trace.
      </p>

      <form class="manual-check-history__filters" (ngSubmit)="applyDateFilter()">
        <mat-form-field appearance="outline">
          <mat-label>From date</mat-label>
          <input matInput type="date" name="fromDate" [(ngModel)]="fromDate" [disabled]="loading()" />
        </mat-form-field>
        <mat-form-field appearance="outline">
          <mat-label>To date</mat-label>
          <input matInput type="date" name="toDate" [(ngModel)]="toDate" [disabled]="loading()" />
        </mat-form-field>
        <button mat-stroked-button type="submit" [disabled]="loading() || invalidDateRange">Apply filter</button>
        <button mat-button type="button" (click)="clearDateFilter()" [disabled]="loading()">Clear filter</button>
        @if (invalidDateRange) {
          <span role="alert">The start date must be on or before the end date.</span>
        }
      </form>

      @if (loading()) {
        <div class="manual-check-history__loading" role="status">Loading history…</div>
      } @else if (errorMessage()) {
        <div class="manual-check-history__callout manual-check-history__callout--error" role="alert">
          <strong>History could not be loaded</strong>
          <span>{{ errorMessage() }}</span>
          <button mat-stroked-button type="button" (click)="load()">Try again</button>
        </div>
      } @else if (runs().length === 0) {
        <div class="manual-check-history__empty">
          @if (dateFilter.fromUtc || dateFilter.toUtcExclusive) {
            <strong>No automated checks in this date range</strong>
            <span>Change or clear the date filter to see other runs.</span>
          } @else {
            <strong>No automated checks yet</strong>
            <span>Completed and failed checks will appear here with their trace.</span>
          }
        </div>
      } @else {
        <div class="manual-check-history__table-wrap">
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Game / source</th>
                <th>Preset</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Duration</th>
                <th>Outcome</th>
                <th>Failure trace</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              @for (run of runs(); track run.id) {
                <tr
                  [class.manual-check-history__row--failed]="run.status === 'Failed'"
                  [class.manual-check-history__row--canceled]="run.status === 'Canceled'">
                  <td>
                    <strong>#{{ run.id }}</strong><br />
                    <small>{{ run.date | date:'medium' }}</small>
                  </td>
                  <td>
                    {{ run.gameName || ('Game #' + run.gameId) }}<br />
                    <small>{{ run.gameUrlName || ('Source #' + run.gameUrlId) }}</small>
                  </td>
                  <td>
                    {{ run.presetName }}
                    @if (run.automaticQueueRunId) {
                      <br /><small>Queue: {{ run.automaticQueueName }} · block {{ (run.automaticQueueBlockIndex ?? 0) + 1 }}</small>
                    }
                  </td>
                  <td>
                    <span [class]="'manual-check-history__status manual-check-history__status--' + run.status.toLowerCase()">
                      {{ statusLabel(run) }}
                    </span>
                  </td>
                  <td>{{ run.checkedProducts }} / {{ run.totalProducts }}</td>
                  <td>{{ formatDuration(run.durationMilliseconds) }}</td>
                  <td>
                    <span class="manual-check-history__outcome--match">{{ run.matchedProducts }} matched</span><br />
                    <span [class.manual-check-history__outcome--failed]="run.failedProducts > 0">
                      {{ run.failedProducts }} failed
                    </span>
                  </td>
                  <td class="manual-check-history__trace-summary">
                    @if (run.errorText) {
                      <span>{{ data.isAdmin ? run.errorText : 'The check could not be completed.' }}</span>
                    } @else if (run.failedProducts > 0) {
                      <span>{{ run.failedProducts }} product error(s) recorded.</span>
                    } @else {
                      <span class="manual-check-history__muted">No errors</span>
                    }
                    @if (data.isAdmin && run.correlationId) {
                      <small title="Correlation ID">Trace {{ run.correlationId }}</small>
                    }
                  </td>
                  <td>
                    <div class="manual-check-history__actions">
                      <button mat-stroked-button type="button" (click)="openTrace(run)">View trace</button>
                      <button
                        mat-button
                        type="button"
                        (click)="loadRun(run)"
                        [disabled]="busyRunId() !== null">
                        Load
                      </button>
                      @if (run.automaticQueueRunId) {
                        <small class="manual-check-history__muted">Managed by its queue</small>
                      } @else if (!isActiveRun(run)) {
                        <button
                          mat-button
                          type="button"
                          (click)="rerun(run)"
                          [disabled]="busyRunId() !== null">
                          {{ busyRunId() === run.id ? 'Starting…' : 'Rerun' }}
                        </button>
                      }
                    </div>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
      <mat-paginator
        [length]="totalCount()"
        [pageIndex]="pageNumber() - 1"
        [pageSize]="20"
        [hidePageSize]="true"
        [disabled]="loading() || !!errorMessage()"
        showFirstLastButtons
        aria-label="Automated check history pages"
        (page)="pageChanged($event)">
      </mat-paginator>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="load()" [disabled]="loading()">Refresh</button>
      <button mat-flat-button type="button" (click)="dialogRef.close()">Close</button>
    </mat-dialog-actions>
  `,
  styles: [`
    .manual-check-history.mat-mdc-dialog-content {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      max-height: none;
      overflow: hidden;
    }
    .manual-check-history__intro, .manual-check-history__filters, mat-paginator { flex: 0 0 auto; }
    .manual-check-history__intro { margin: 0 0 1rem; color: #64748b; }
    .manual-check-history__filters { display: flex; flex-wrap: wrap; align-items: baseline; gap: .75rem; }
    .manual-check-history__filters span { color: #991b1b; }
    .manual-check-history__loading, .manual-check-history__empty { display: flex; min-height: 12rem; flex-direction: column; align-items: center; justify-content: center; gap: .4rem; color: #64748b; text-align: center; }
    .manual-check-history__table-wrap { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: auto; border: 1px solid #e2e8f0; border-radius: .5rem; }
    table { width: 100%; border-collapse: collapse; font-size: .875rem; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: .7rem; text-align: left; vertical-align: top; }
    th { color: #475569; position: sticky; top: 0; z-index: 2; background: #f8fafc; }
    tbody { isolation: isolate; }
    tbody tr:last-child td { border-bottom: 0; }
    small, .manual-check-history__muted { color: #64748b; }
    .manual-check-history__row--failed { background: #fffafa; }
    .manual-check-history__row--canceled { background: #fffbeb; }
    .manual-check-history__actions { display: flex; flex-direction: column; align-items: stretch; gap: .25rem; white-space: nowrap; }
    .manual-check-history__status { display: inline-block; border-radius: 999px; padding: .2rem .5rem; background: #e2e8f0; }
    .manual-check-history__status--succeeded { background: #dcfce7; color: #166534; }
    .manual-check-history__status--completedwitherrors { background: #fef3c7; color: #92400e; }
    .manual-check-history__status--failed { background: #fee2e2; color: #991b1b; }
    .manual-check-history__status--running { background: #dbeafe; color: #1e40af; }
    .manual-check-history__status--pauserequested { background: #e0e7ff; color: #3730a3; }
    .manual-check-history__status--paused { background: #f1f5f9; color: #334155; }
    .manual-check-history__status--canceled { background: #fef3c7; color: #92400e; }
    .manual-check-history__outcome--match { color: #166534; }
    .manual-check-history__outcome--failed { color: #b91c1c; font-weight: 600; }
    .manual-check-history__trace-summary { min-width: 15rem; max-width: 24rem; }
    .manual-check-history__trace-summary small { display: block; margin-top: .35rem; overflow-wrap: anywhere; }
    .manual-check-history__callout { display: flex; flex-direction: column; align-items: flex-start; gap: .4rem; border: 1px solid #cbd5e1; border-radius: .375rem; background: #f8fafc; padding: .75rem; color: #334155; }
    .manual-check-history__callout--error { border-color: #fecaca; background: #fef2f2; color: #991b1b; }
    @media (max-height: 500px), (max-width: 480px) and (max-height: 700px) {
      .manual-check-history.mat-mdc-dialog-content { display: block; overflow: auto; }
      .manual-check-history__table-wrap { overflow: visible; }
    }
  `],
})
export class ManualCheckHistoryDialogComponent implements OnInit {
  readonly formatDuration = formatDuration;
  readonly data = inject<ManualCheckHistoryDialogData>(MAT_DIALOG_DATA);
  readonly dialogRef = inject<MatDialogRef<ManualCheckHistoryDialogComponent, number>>(MatDialogRef);
  private readonly dialog = inject(MatDialog);
  private readonly manualCheckService = inject(ManualCheckService);
  private readonly destroyRef = inject(DestroyRef);

  readonly runs = signal<ManualCheckRunSummary[]>([]);
  readonly loading = signal(false);
  readonly busyRunId = signal<number | null>(null);
  readonly errorMessage = signal('');
  readonly pageNumber = signal(1);
  readonly totalCount = signal(0);
  fromDate = '';
  toDate = '';
  dateFilter: Pick<ManualCheckHistoryQuery, 'fromUtc' | 'toUtcExclusive'> = {};

  get invalidDateRange(): boolean {
    return !!this.fromDate && !!this.toDate && this.fromDate > this.toDate;
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    if (this.loading()) {
      return;
    }
    this.loading.set(true);
    this.errorMessage.set('');
    this.manualCheckService.getRunHistory({
      gameId: this.data.gameId,
      pageNumber: this.pageNumber(),
      ...this.dateFilter,
    })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loading.set(false)),
      )
      .subscribe({
        next: (page) => {
          this.runs.set(page.items);
          this.pageNumber.set(page.pageNumber);
          this.totalCount.set(page.totalCount);
        },
        error: (error) => {
          this.errorMessage.set(this.getError(error, 'Unable to load automated-check history.'));
        },
      });
  }

  pageChanged(event: PageEvent): void {
    if (this.loading()) {
      return;
    }
    this.pageNumber.set(event.pageIndex + 1);
    this.load();
  }

  applyDateFilter(): void {
    if (this.loading() || this.invalidDateRange) {
      return;
    }
    const from = this.fromDate ? new Date(`${this.fromDate}T00:00:00`) : undefined;
    const to = this.toDate ? new Date(`${this.toDate}T00:00:00`) : undefined;
    if (to) {
      to.setDate(to.getDate() + 1);
    }
    this.dateFilter = { fromUtc: from?.toISOString(), toUtcExclusive: to?.toISOString() };
    this.pageNumber.set(1);
    this.load();
  }

  clearDateFilter(): void {
    if (this.loading()) {
      return;
    }
    this.fromDate = '';
    this.toDate = '';
    this.dateFilter = {};
    this.pageNumber.set(1);
    this.load();
  }

  statusLabel(run: ManualCheckRunSummary): string {
    if (run.status === 'CompletedWithErrors') {
      return 'Completed with errors';
    }
    return run.status === 'PauseRequested' ? 'Pausing' : run.status;
  }

  isActiveRun(run: ManualCheckRunSummary): boolean {
    return run.status === 'Queued' ||
      run.status === 'Running' ||
      run.status === 'PauseRequested' ||
      run.status === 'Paused';
  }

  loadRun(run: ManualCheckRunSummary): void {
    this.dialogRef.close(run.id);
  }

  openTrace(run: ManualCheckRunSummary): void {
    const initialView: ManualCheckTraceView = run.failedProducts > 0 || run.status === 'Failed'
      ? 'errors'
      : 'results';
    const data: ManualCheckTraceDialogData = { runId: run.id, initialView };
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

  rerun(run: ManualCheckRunSummary): void {
    if (this.busyRunId() !== null) {
      return;
    }
    this.busyRunId.set(run.id);
    this.errorMessage.set('');
    this.manualCheckService.rerun(run.id)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.busyRunId.set(null)),
      )
      .subscribe({
        next: (accepted) => this.dialogRef.close(accepted.runId),
        error: (error) => {
          this.errorMessage.set(this.getError(error, 'Unable to rerun this check.'));
        },
      });
  }

  private getError(error: unknown, fallback: string): string {
    if (!this.data.isAdmin && (!(error instanceof HttpErrorResponse) || error.status !== 429)) {
      return fallback;
    }
    if (error instanceof HttpErrorResponse) {
      const detail = this.data.isAdmin ? error.error?.detail ?? error.error?.message : undefined;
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
