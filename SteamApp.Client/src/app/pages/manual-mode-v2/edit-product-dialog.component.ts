import { ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { finalize } from 'rxjs';

import { ProductService } from '../../services';

export interface EditedProduct {
  name: string;
  rating: number | null;
  isActive: boolean;
}

@Component({
  selector: 'steam-edit-product-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title>Edit product</h2>
    <form [formGroup]="form" (ngSubmit)="save()">
      <mat-dialog-content class="grid gap-3">
        @if (loading()) {
          <p role="status">Loading product…</p>
        } @else if (loaded()) {
          <fieldset class="grid gap-3" [disabled]="saving()">
            <label class="grid gap-1">
              Name
              <input formControlName="name" required class="rounded border border-slate-300 px-2 py-1" />
            </label>
            <label class="grid gap-1">
              Rating
              <select formControlName="rating" class="rounded border border-slate-300 px-2 py-1">
                <option [ngValue]="null">Unrated</option>
                @for (rating of ratingOptions; track rating) {
                  <option [ngValue]="rating">{{ rating }}</option>
                }
              </select>
            </label>
            <label class="flex items-center gap-2">
              <input type="checkbox" formControlName="isActive" /> Active
            </label>
          </fieldset>
        }
        @if (error()) {
          <p role="alert" class="text-red-700">{{ error() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end">
        <button mat-button mat-dialog-close type="button" [disabled]="saving()">Cancel</button>
        <button mat-flat-button type="submit" [disabled]="!loaded() || !canSave">
          {{ saving() ? 'Saving…' : 'Save changes' }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class EditProductDialogComponent implements OnInit {
  private readonly productId = inject<number>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject<MatDialogRef<EditProductDialogComponent, EditedProduct>>(MatDialogRef);
  private readonly productService = inject(ProductService);
  private readonly destroyRef = inject(DestroyRef);

  readonly loading = signal(true);
  readonly loaded = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly ratingOptions = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: Validators.required }),
    rating: new FormControl<number | null>(null),
    isActive: new FormControl(false, { nonNullable: true }),
  });

  ngOnInit(): void {
    this.productService.getById(this.productId).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.loading.set(false)),
    ).subscribe({
      next: (product) => {
        const rating = product.rating ?? null;
        if (rating !== null && !this.ratingOptions.includes(rating)) {
          this.ratingOptions.push(rating);
        }
        this.form.setValue({ name: product.name ?? '', rating, isActive: product.isActive ?? false });
        this.loaded.set(true);
      },
      error: () => this.error.set('Unable to load the product.'),
    });
  }

  get canSave(): boolean {
    return !this.saving() && this.form.valid && this.form.controls.name.value.trim().length > 0;
  }

  save(): void {
    if (!this.loaded() || !this.canSave) { return; }

    const product = this.form.getRawValue();
    this.saving.set(true);
    this.dialogRef.disableClose = true;
    this.error.set('');
    this.productService.update(this.productId, product).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.saving.set(false);
        this.dialogRef.disableClose = false;
      }),
    ).subscribe({
      next: () => this.dialogRef.close(product),
      error: () => this.error.set('Unable to save the product. Try again.'),
    });
  }
}
