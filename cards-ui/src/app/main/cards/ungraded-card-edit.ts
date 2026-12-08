import { Component, inject, OnInit, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { Card, CardService, CardUpdate, CONDITIONS } from './card.service';

const required = [Validators.required, Validators.pattern(/\S/)];

/** The card to edit, or null to add one of `sport` (empty to choose). */
export interface UngradedCardEditData {
  card: Card | null;
  sport: string;
}

/**
 * An admin's dialog for adding an ungraded card or editing or deleting one; it closes once the
 * API has made the change.
 */
@Component({
  selector: 'app-ungraded-card-edit',
  imports: [ReactiveFormsModule, MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatInputModule, MatSelectModule],
  templateUrl: './ungraded-card-edit.html',
  styleUrl: './card-edit.scss',
})
export class UngradedCardEditComponent implements OnInit {
  protected readonly sports = ['Baseball', 'Basketball', 'Football', 'Hockey'];
  protected readonly conditions = CONDITIONS;
  protected readonly cards = inject(CardService);
  private readonly data = inject<UngradedCardEditData>(MAT_DIALOG_DATA);
  protected readonly card = this.data.card;
  private readonly dialogRef = inject(MatDialogRef<UngradedCardEditComponent>);
  /** Whether Delete was pressed once and now asks to be confirmed. */
  protected readonly confirmingDelete = signal(false);
  protected readonly form = new FormGroup({
    player: new FormControl('', { nonNullable: true, validators: [...required, Validators.maxLength(255)] }),
    sport: new FormControl('', { nonNullable: true, validators: Validators.required }),
    year: new FormControl<number | null>(null, [Validators.required, Validators.min(1800), Validators.max(2100)]),
    setName: new FormControl('', { nonNullable: true, validators: [...required, Validators.maxLength(255)] }),
    cardNumber: new FormControl('', { nonNullable: true, validators: [...required, Validators.maxLength(20)] }),
    variety: new FormControl('', { nonNullable: true, validators: Validators.maxLength(255) }),
    condition: new FormControl('', { nonNullable: true }),
    quantity: new FormControl<number | null>(1, [Validators.required, Validators.min(1), Validators.max(9999), Validators.pattern(/^\d+$/)]),
    value: new FormControl<number | null>(null, [Validators.min(0), Validators.max(99999999.99), Validators.pattern(/^\d+(\.\d{1,2})?$/)]),
    ebayUrl: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(2048), Validators.pattern(/^\s*(https?:\/\/\S+)?\s*$/)],
    }),
    notes: new FormControl('', { nonNullable: true, validators: Validators.maxLength(2000) }),
    hasPhotos: new FormControl(false, { nonNullable: true }),
  });
  private initialValues = JSON.stringify(this.normalizedValues());

  ngOnInit(): void {
    if (this.card) {
      const { player, sport, year, setName, cardNumber, variety, condition, quantity, value, ebayUrl, notes, photoId } = this.card;
      this.form.setValue({
        player, sport, year, setName, cardNumber, quantity, value,
        variety: variety ?? '', condition: condition ?? '', ebayUrl: ebayUrl ?? '', notes: notes ?? '',
        hasPhotos: photoId !== null,
      });
    } else if (this.data.sport) {
      this.form.controls.sport.setValue(this.data.sport);
    }
    this.initialValues = JSON.stringify(this.normalizedValues());
    this.cards.clearSaveError();
  }

  protected hasChanges(): boolean {
    return JSON.stringify(this.normalizedValues()) !== this.initialValues;
  }

  /** The photo file names for this card, once it has an ID. */
  protected photoNames(): string {
    return this.card ? `ungraded-${this.card.id}-front.jpg and ungraded-${this.card.id}-back.jpg` : '';
  }

  protected async save(): Promise<void> {
    if (this.form.invalid || this.cards.saving()) {
      this.form.markAllAsTouched();
      return;
    }
    if (!this.hasChanges() && this.card) return;
    const values = this.normalizedValues();
    await this.closeWhenDone(this.card ? this.cards.save(this.card.id, values) : this.cards.add(values));
  }

  protected async delete(): Promise<void> {
    if (!this.card || this.cards.saving()) return;
    if (!this.confirmingDelete()) {
      this.confirmingDelete.set(true);
      return;
    }
    await this.closeWhenDone(this.cards.delete(this.card.id));
  }

  private async closeWhenDone(change: Promise<boolean>): Promise<void> {
    this.dialogRef.disableClose = true;
    const done = await change;
    this.dialogRef.disableClose = false;
    if (done) this.dialogRef.close();
  }

  private normalizedValues(): CardUpdate {
    const values = this.form.getRawValue();
    return {
      certNumber: null,
      grade: null,
      player: values.player.trim(),
      sport: values.sport,
      year: values.year ?? 0,
      setName: values.setName.trim(),
      cardNumber: values.cardNumber.trim(),
      variety: values.variety.trim() || null,
      condition: values.condition || null,
      quantity: values.quantity ?? 1,
      value: values.value ?? null,
      ebayUrl: values.ebayUrl.trim() || null,
      notes: values.notes.trim() || null,
      hasPhotos: values.hasPhotos,
    };
  }
}
