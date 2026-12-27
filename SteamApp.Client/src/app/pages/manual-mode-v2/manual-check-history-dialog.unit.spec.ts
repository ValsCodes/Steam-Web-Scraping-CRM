import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { of, Subject } from 'rxjs';

import { ManualCheckHistoryPage, ManualCheckRunSummary } from '../../models';
import { ManualCheckService } from '../../services';
import { ManualCheckHistoryDialogComponent } from './manual-check-history-dialog.component';
import {
  ManualCheckTraceDialogComponent,
  ManualCheckTraceDialogData,
} from './manual-check-trace-dialog.component';

describe('ManualCheckHistoryDialogComponent', () => {
  let fixture: ComponentFixture<ManualCheckHistoryDialogComponent>;
  let component: ManualCheckHistoryDialogComponent;
  let service: jasmine.SpyObj<ManualCheckService>;
  let openDialog: jasmine.Spy;
  let closeDialog: jasmine.Spy;

  const failedRun: ManualCheckRunSummary = {
    id: 42,
    presetId: 3,
    presetName: 'Mean Green',
    gameId: 440,
    gameName: 'Team Fortress 2',
    gameUrlId: 8,
    gameUrlName: 'Steam Market',
    totalProducts: 2,
    checkedProducts: 2,
    matchedProducts: 0,
    failedProducts: 2,
    progress: {
      totalProducts: 2,
      checkedProducts: 2,
      matchedProducts: 0,
      failedProducts: 2,
    },
    status: 'Failed',
    date: '2026-08-15T10:00:00Z',
    startedAtUtc: '2026-08-15T10:00:01Z',
    completedAtUtc: '2026-08-15T10:00:10Z',
    durationMilliseconds: 9000,
    correlationId: 'trace-42',
    errorText: 'All 2 product checks failed. Most common error: Steam returned HTTP 429.',
  };

  beforeEach(async () => {
    service = jasmine.createSpyObj<ManualCheckService>('ManualCheckService', ['getRunHistory', 'rerun']);
    service.getRunHistory.and.returnValue(of({
      items: [failedRun], pageNumber: 1, pageSize: 20, totalCount: 41, totalPages: 3,
    }));
    closeDialog = jasmine.createSpy('close');

    await TestBed.configureTestingModule({
      imports: [ManualCheckHistoryDialogComponent],
      providers: [
        { provide: ManualCheckService, useValue: service },
        { provide: MatDialogRef, useValue: { close: closeDialog } },
        { provide: MAT_DIALOG_DATA, useValue: { gameId: 440 } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ManualCheckHistoryDialogComponent);
    component = fixture.componentInstance;
    const dialogOwner = component as unknown as { dialog: MatDialog };
    openDialog = spyOn(dialogOwner.dialog, 'open');
    fixture.detectChanges();
  });

  it('requests a new server page and displays only that page of runs', () => {
    expect(service.getRunHistory).toHaveBeenCalledOnceWith({ gameId: 440, pageNumber: 1 });
    const secondPage = { ...failedRun, id: 21 };
    service.getRunHistory.and.returnValue(of({
      items: [secondPage], pageNumber: 2, pageSize: 20, totalCount: 41, totalPages: 3,
    }));

    component.pageChanged({ pageIndex: 1, pageSize: 20, length: 41 });
    fixture.detectChanges();

    expect(service.getRunHistory).toHaveBeenCalledWith({ gameId: 440, pageNumber: 2 });
    expect(component.pageNumber()).toBe(2);
    expect(component.totalCount()).toBe(41);
    expect(fixture.nativeElement.textContent).toContain('#21');
    expect(fixture.nativeElement.textContent).not.toContain('#42');
  });

  it('applies inclusive local dates, resets to the first page, and clears both bounds', () => {
    component.pageNumber.set(2);
    component.fromDate = '2026-08-15';
    component.toDate = '2026-08-15';
    component.applyDateFilter();

    expect(service.getRunHistory).toHaveBeenCalledWith({
      gameId: 440,
      pageNumber: 1,
      fromUtc: new Date(2026, 7, 15).toISOString(),
      toUtcExclusive: new Date(2026, 7, 16).toISOString(),
    });

    component.clearDateFilter();

    expect(service.getRunHistory).toHaveBeenCalledWith({ gameId: 440, pageNumber: 1 });
    expect(component.fromDate).toBe('');
    expect(component.toDate).toBe('');
  });

  it('does not request a reversed date range or a second page during loading', () => {
    component.fromDate = '2026-08-16';
    component.toDate = '2026-08-15';
    component.applyDateFilter();
    expect(service.getRunHistory).toHaveBeenCalledTimes(1);

    service.getRunHistory.and.returnValue(new Subject<ManualCheckHistoryPage>());
    component.load();
    component.pageChanged({ pageIndex: 1, pageSize: 20, length: 41 });
    expect(service.getRunHistory).toHaveBeenCalledTimes(2);
    expect(component.pageNumber()).toBe(1);
  });

  it('hides diagnostic details from members even when the response contains them', () => {
    const text = fixture.nativeElement.textContent;
    expect(text).toContain('The check could not be completed.');
    expect(text).not.toContain('All 2 product checks failed');
    expect(text).not.toContain('trace-42');
  });

  it('shows failure, correlation, and duration to administrators', () => {
    Object.assign(component.data, { isAdmin: true });
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    expect(text).toContain('All 2 product checks failed');
    expect(text).toContain('Trace trace-42');
    expect(text).toContain('9.0 s');
    expect(fixture.nativeElement.querySelector('.manual-check-history__viewer')).toBeNull();
  });

  it('keeps the sticky header above actions and scrolls the table within the dialog', async () => {
    service.getRunHistory.and.returnValue(of({
      items: Array.from({ length: 20 }, (_, index) => ({ ...failedRun, id: index + 1 })),
      pageNumber: 1, pageSize: 20, totalCount: 41, totalPages: 3,
    }));
    openDialog.and.callThrough();
    const ref = TestBed.inject(MatDialog).open(ManualCheckHistoryDialogComponent, {
      data: {}, width: 'min(76rem, 96vw)', maxWidth: '96vw', maxHeight: '92vh',
      autoFocus: false, enterAnimationDuration: 0, exitAnimationDuration: 0,
    });

    try {
      await fixture.whenStable();
      const dialog = document.getElementById(ref.id)!;
      const surface = dialog.querySelector<HTMLElement>('.mat-mdc-dialog-surface')!;
      const content = dialog.querySelector<HTMLElement>('.manual-check-history')!;
      const tableWrap = dialog.querySelector<HTMLElement>('.manual-check-history__table-wrap')!;
      const paginator = dialog.querySelector<HTMLElement>('mat-paginator')!;
      const header = dialog.querySelector<HTMLElement>('th:last-child')!;
      const button = dialog.querySelector<HTMLButtonElement>('tbody tr:nth-child(4) .manual-check-history__actions button')!;
      const scrollArea = getComputedStyle(content).overflowY === 'hidden' ? tableWrap : content;
      const otherArea = scrollArea === tableWrap ? content : tableWrap;

      expect(scrollArea.scrollHeight).toBeGreaterThan(scrollArea.clientHeight);
      expect(otherArea.scrollHeight).toBeLessThanOrEqual(otherArea.clientHeight + 1);
      expect(surface.scrollHeight).toBeLessThanOrEqual(surface.clientHeight + 1);
      if (scrollArea === tableWrap) {
        expect(paginator.getBoundingClientRect().bottom).toBeLessThanOrEqual(content.getBoundingClientRect().bottom + 1);
      }

      scrollArea.scrollLeft = scrollArea.scrollWidth;
      scrollArea.scrollTop += button.getBoundingClientRect().top - scrollArea.getBoundingClientRect().top - scrollArea.clientTop;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const headerRect = header.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      const x = buttonRect.left + buttonRect.width / 2;
      const y = Math.max(headerRect.top, buttonRect.top) + 5;
      const topElement = document.elementFromPoint(x, y);

      expect(y).toBeLessThan(headerRect.bottom);
      expect(y).toBeLessThan(buttonRect.bottom);
      expect(header.contains(topElement)).withContext(`Top element: ${topElement?.tagName}, header: ${headerRect.top}, button: ${buttonRect.top}`).toBeTrue();
    } finally {
      ref.close();
    }
  });

  it('opens failed history traces in the separate result dialog', () => {
    component.openTrace(failedRun);

    expect(openDialog).toHaveBeenCalledWith(
      ManualCheckTraceDialogComponent,
      jasmine.objectContaining<Partial<{ data: ManualCheckTraceDialogData }>>({
        data: { runId: 42, initialView: 'errors' },
      }),
    );
  });

  it('opens successful history traces on the checks view', () => {
    const succeeded: ManualCheckRunSummary = {
      ...failedRun,
      status: 'Succeeded',
      failedProducts: 0,
      errorText: null,
    };

    component.openTrace(succeeded);

    expect(openDialog).toHaveBeenCalledWith(
      ManualCheckTraceDialogComponent,
      jasmine.objectContaining<Partial<{ data: ManualCheckTraceDialogData }>>({
        data: { runId: 42, initialView: 'results' },
      }),
    );
  });

  it('shows load for every history status, including queue-created records', () => {
    const statuses: ManualCheckRunSummary['status'][] = [
      'Queued',
      'Running',
      'PauseRequested',
      'Paused',
      'Succeeded',
      'CompletedWithErrors',
      'Failed',
      'Canceled',
    ];
    const runs = statuses.map((status, index) => ({
      ...failedRun,
      id: index + 1,
      status,
      automaticQueueRunId: index === 0 ? 100 : null,
    }));
    service.getRunHistory.and.returnValue(of({
      items: runs, pageNumber: 1, pageSize: 20, totalCount: runs.length, totalPages: 1,
    }));

    component.load();
    fixture.detectChanges();

    const loadButtons = Array.from<HTMLButtonElement>(
      fixture.nativeElement.querySelectorAll('button'),
    ).filter((button) => button.textContent?.trim() === 'Load');
    expect(loadButtons.length).toBe(statuses.length);
  });

  it('loads a paused run into manual mode', () => {
    const paused: ManualCheckRunSummary = {
      ...failedRun,
      status: 'Paused',
      completedAtUtc: null,
      errorText: null,
    };

    expect(component.isActiveRun(paused)).toBeTrue();

    component.loadRun(paused);

    expect(closeDialog).toHaveBeenCalledOnceWith(42);
  });
});
