import { CdkCopyToClipboard, Clipboard, PendingCopy } from '@angular/cdk/clipboard';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';
import { By } from '@angular/platform-browser';

import { ManualCheckProductTrace } from '../../models';
import { ManualCheckSteamResultDialogComponent } from './manual-check-steam-result-dialog.component';

describe('ManualCheckSteamResultDialogComponent', () => {
  let fixture: ComponentFixture<ManualCheckSteamResultDialogComponent>;
  let clipboard: jasmine.SpyObj<Clipboard>;
  let pendingCopy: jasmine.SpyObj<PendingCopy>;

  const trace: ManualCheckProductTrace = {
    productId: 1,
    productName: 'Rocket Launcher',
    fullUrl: 'https://steamcommunity.com/market/listings/440/Rocket%20Launcher',
    matchEvaluated: true,
    matched: true,
    matchedAssetCount: 1,
    steamApiResultJson: '{"success":true,"value":"<script>alert(1)</script>"}',
    durationMilliseconds: 10,
  };

  beforeEach(async () => {
    pendingCopy = jasmine.createSpyObj<PendingCopy>('PendingCopy', ['copy', 'destroy']);
    pendingCopy.copy.and.returnValue(true);
    clipboard = jasmine.createSpyObj<Clipboard>('Clipboard', ['beginCopy']);
    clipboard.beginCopy.and.returnValue(pendingCopy);

    await TestBed.configureTestingModule({
      imports: [ManualCheckSteamResultDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: trace },
        { provide: Clipboard, useValue: clipboard },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ManualCheckSteamResultDialogComponent);
    fixture.detectChanges();
  });

  it('pretty-prints the parsed Steam response as inert text', () => {
    const pre: HTMLElement = fixture.nativeElement.querySelector('pre');

    expect(pre.textContent).toContain('"success": true');
    expect(pre.textContent).toContain('<script>alert(1)</script>');
    expect(pre.querySelector('script')).toBeNull();
  });

  it('copies the stored response exactly and confirms success', async () => {
    const button: HTMLButtonElement = fixture.debugElement.query(By.directive(CdkCopyToClipboard)).nativeElement;

    button.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(clipboard.beginCopy).toHaveBeenCalledOnceWith(trace.steamApiResultJson!);
    expect(pendingCopy.destroy).toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Copied');
  });
});
