import { CurrencyPipe } from '@angular/common';
import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSortModule, Sort } from '@angular/material/sort';
import { MatTableModule } from '@angular/material/table';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AuthService } from '../../auth/auth.service';
import { CardEditComponent } from './card-edit';
import { Card, CardService, CONDITIONS, cardPhotoUrl, hasPhotos, PhotographedCard, psaCertUrl } from './card.service';
import { CardZoomComponent, CardZoomData } from './card-zoom';
import { FullTextTooltipDirective } from './full-text-tooltip';
import { UngradedCardEditComponent, UngradedCardEditData } from './ungraded-card-edit';

/** The table's filters; empty strings and nulls match every card. */
export interface CardFilters {
  search: string;
  sport: string;
  graded: '' | 'graded' | 'ungraded';
  condition: string;
  listing: '' | 'listed' | 'unlisted';
  yearFrom: number | null;
  yearTo: number | null;
}

const NO_FILTERS: CardFilters = { search: '', sport: '', graded: '', condition: '', listing: '', yearFrom: null, yearTo: null };

/** Whether a card passes the filters; the search looks in the player, set, number, variety, grade, cert number and notes. */
export function matchesFilters(card: Card, filters: CardFilters): boolean {
  const search = filters.search.trim().toLocaleLowerCase();
  if (search) {
    const text = [card.player, card.setName, card.cardNumber, card.variety, card.grade, card.certNumber, card.notes, String(card.year)]
      .filter(Boolean).join(' ').toLocaleLowerCase();
    if (!search.split(/\s+/).every((word) => text.includes(word))) return false;
  }
  if (filters.sport && card.sport !== filters.sport) return false;
  if (filters.graded === 'graded' && !card.graded) return false;
  if (filters.graded === 'ungraded' && card.graded) return false;
  if (filters.condition && card.condition !== filters.condition) return false;
  if (filters.listing === 'listed' && !card.ebayUrl) return false;
  if (filters.listing === 'unlisted' && card.ebayUrl) return false;
  if (filters.yearFrom !== null && card.year < filters.yearFrom) return false;
  if (filters.yearTo !== null && card.year > filters.yearTo) return false;
  return true;
}

/** A PSA grade's number, e.g. 8 for "NM-MT 8", or null without one. */
function gradeNumber(grade: string | null): number | null {
  const match = grade ? /(\d+(?:\.\d+)?)$/.exec(grade) : null;
  return match ? Number(match[1]) : null;
}

/**
 * Sorts by a column: grades by their PSA number and conditions best first; cards without a value go last
 * either way.
 */
export function sortCards(cards: Card[], sort: Sort): Card[] {
  if (!sort.direction) return cards;
  const direction = sort.direction === 'asc' ? 1 : -1;
  const key = (card: Card): string | number | null => {
    switch (sort.active) {
      case 'grade':
        return gradeNumber(card.grade);
      case 'condition':
        return card.condition ? CONDITIONS.indexOf(card.condition as (typeof CONDITIONS)[number]) : null;
      case 'total':
        return card.value === null ? null : card.value * card.quantity;
      default: {
        const value = card[sort.active as keyof Card];
        return value === undefined || typeof value === 'boolean' ? null : value;
      }
    }
  };
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...cards].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return direction * (typeof x === 'number' && typeof y === 'number' ? x - y : collator.compare(String(x), String(y)));
  });
}

/**
 * Every card, graded and ungraded, in a table that can be filtered and sorted, starting on one sport. Admins
 * edit cards here and add ungraded ones.
 */
@Component({
  selector: 'app-card-table',
  imports: [CurrencyPipe, MatButtonModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule, MatSortModule, MatTableModule, MatTooltipModule, FullTextTooltipDirective],
  templateUrl: './card-table.html',
  styleUrl: './card-table.scss',
})
export class CardTableComponent {
  /** The sport the table starts filtered to, and returns to when the filters are cleared; empty for all. */
  readonly sport = input('');
  protected readonly cards = inject(CardService);
  protected readonly auth = inject(AuthService);
  private readonly dialog = inject(MatDialog);
  protected readonly sports = ['Baseball', 'Basketball', 'Football', 'Hockey'];
  protected readonly conditions = CONDITIONS;
  private readonly defaultFilters = computed<CardFilters>(() => ({ ...NO_FILTERS, sport: this.sport() }));
  protected readonly filters = linkedSignal(() => this.defaultFilters());
  protected readonly sort = signal<Sort>({ active: 'year', direction: 'asc' });
  protected readonly filtered = computed(() => {
    const filters = this.filters();
    return sortCards(this.cards.cards().filter((card) => matchesFilters(card, filters)), this.sort());
  });
  protected readonly filtering = computed(() => JSON.stringify(this.filters()) !== JSON.stringify(this.defaultFilters()));
  /** The shown cards' copies and estimated value (each card's value times its quantity). */
  protected readonly totals = computed(() => this.filtered().reduce(
    (totals, card) => ({
      copies: totals.copies + card.quantity,
      value: totals.value + (card.value ?? 0) * card.quantity,
      valued: totals.valued || card.value !== null,
    }),
    { copies: 0, value: 0, valued: false },
  ));
  protected readonly columns = computed(() => [
    'photo', 'player', 'sport', 'year', 'setName', 'cardNumber', 'variety', 'grade', 'condition', 'quantity', 'value', 'total', 'ebay', 'notes',
    ...(this.auth.isAdmin() ? ['actions'] : []),
  ]);
  protected readonly cardPhotoUrl = cardPhotoUrl;
  protected readonly psaCertUrl = psaCertUrl;
  protected readonly trackById = (_: number, card: Card): number => card.id;

  protected setFilter<K extends keyof CardFilters>(key: K, value: CardFilters[K]): void {
    this.filters.update((filters) => ({ ...filters, [key]: value }));
  }

  /** A year box's number, or null when it is empty or not a number. */
  protected setYear(key: 'yearFrom' | 'yearTo', input: HTMLInputElement): void {
    this.setFilter(key, input.value === '' || Number.isNaN(input.valueAsNumber) ? null : input.valueAsNumber);
  }

  protected clearFilters(): void {
    this.filters.set(this.defaultFilters());
  }

  protected cardTitle(card: Card): string {
    return `${card.year} ${card.setName} #${card.cardNumber}`;
  }

  protected zoom(card: PhotographedCard): void {
    const data: CardZoomData = { card, side: 'front' };
    this.dialog.open(CardZoomComponent, { data, width: '720px', maxWidth: 'calc(100vw - 32px)', autoFocus: 'dialog' });
  }

  protected edit(card: Card): void {
    if (card.graded) {
      this.dialog.open(CardEditComponent, { data: card, width: '520px', maxWidth: 'calc(100vw - 32px)' });
    } else {
      this.openUngraded({ card, sport: card.sport });
    }
  }

  /** Adds an ungraded card, of the sport the table is filtered to. */
  protected add(): void {
    this.openUngraded({ card: null, sport: this.filters().sport });
  }

  /** Narrows a card with photos for the template, so its photo ID is a string. */
  protected withPhotos(card: Card): PhotographedCard | null {
    return hasPhotos(card) ? card : null;
  }

  private openUngraded(data: UngradedCardEditData): void {
    this.dialog.open(UngradedCardEditComponent, { data, width: '560px', maxWidth: 'calc(100vw - 32px)' });
  }
}
