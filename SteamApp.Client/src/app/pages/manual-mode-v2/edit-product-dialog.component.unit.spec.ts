import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of, Subject, throwError } from 'rxjs';

import { ProductService } from '../../services';
import { EditProductDialogComponent } from './edit-product-dialog.component';

describe('EditProductDialogComponent', () => {
  let component: EditProductDialogComponent;
  let service: jasmine.SpyObj<ProductService>;
  let dialogRef: { close: jasmine.Spy; disableClose: boolean };

  beforeEach(() => {
    service = jasmine.createSpyObj<ProductService>('ProductService', ['getById', 'update']);
    service.getById.and.returnValue(of({
      id: 6, gameId: 2, gameName: 'Game', name: 'Original', rating: 5, isActive: true, tags: [],
    }));
    dialogRef = { close: jasmine.createSpy('close'), disableClose: false };

    TestBed.configureTestingModule({
      imports: [EditProductDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: 6 },
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: ProductService, useValue: service },
      ],
    });

    const fixture = TestBed.createComponent(EditProductDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('loads the current product and returns the saved values after the update succeeds', () => {
    expect(service.getById).toHaveBeenCalledOnceWith(6);
    expect(component.form.getRawValue()).toEqual({ name: 'Original', rating: 5, isActive: true });
    const request = new Subject<void>();
    service.update.and.returnValue(request);
    const edits = { name: 'Renamed', rating: null, isActive: false };
    component.form.setValue(edits);

    component.save();
    component.save();

    expect(service.update).toHaveBeenCalledOnceWith(6, edits);
    expect(dialogRef.close).not.toHaveBeenCalled();
    request.next();
    request.complete();
    expect(dialogRef.close).toHaveBeenCalledOnceWith(edits);
  });

  it('keeps the draft and allows retrying after an update failure', () => {
    service.update.and.returnValue(throwError(() => new Error('Failed')));
    component.form.controls.name.setValue('Retry this name');

    component.save();

    expect(dialogRef.close).not.toHaveBeenCalled();
    expect(dialogRef.disableClose).toBeFalse();
    expect(component.error()).toContain('Unable to save');
    expect(component.form.controls.name.value).toBe('Retry this name');

    service.update.and.returnValue(of(void 0));
    component.save();

    expect(dialogRef.close).toHaveBeenCalledOnceWith({ name: 'Retry this name', rating: 5, isActive: true });
  });
});
