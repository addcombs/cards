import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { inject, Service, signal } from '@angular/core';
import { fetchAuthSession } from 'aws-amplify/auth';
import { firstValueFrom } from 'rxjs';
import { PROJECT_SETTINGS } from '../../project.settings';

/**
 * A card in the collection: graded by PSA (shown in the sport tabs) or not (the Ungraded table). A graded card
 * always has a photo ID; an ungraded one has `ungraded-<id>` once its photos are uploaded, otherwise null.
 */
export interface Card {
  id: number;
  photoId: string | null;
  graded: boolean;
  certNumber: string | null;
  sport: string;
  year: number;
  setName: string;
  cardNumber: string;
  player: string;
  variety: string | null;
  grade: string | null;
  ebayUrl: string | null;
  condition: string | null;
  quantity: number;
  /** Estimated value or asking price in US dollars, for one copy. */
  value: number | null;
  notes: string | null;
}

/** A card with its photos uploaded, as every graded card has. */
export type PhotographedCard = Card & { photoId: string };

/**
 * A card's editable details; whether it is graded and a graded card's photo ID are fixed. `hasPhotos` says
 * an ungraded card's photos are uploaded.
 */
export type CardUpdate = Omit<Card, 'id' | 'photoId' | 'graded'> & { hasPhotos: boolean };

/** Raw-card conditions for ungraded cards, best first, as the API accepts them. */
export const CONDITIONS = [
  'Gem Mint', 'Mint', 'Near Mint-Mint', 'Near Mint', 'Excellent-Mint', 'Excellent',
  'Very Good-Excellent', 'Very Good', 'Good', 'Fair', 'Poor',
] as const;

type CardState = 'idle' | 'loading' | 'ready' | 'error';

export type CardSide = 'front' | 'back';

const SESSION_ERROR = 'Your session is invalid or your email is not verified. Sign out and sign in again.';

export function hasPhotos(card: Card): card is PhotographedCard {
  return card.photoId !== null;
}

/**
 * The photo of one side of a card, served by the UI's CloudFront distribution from the photo bucket:
 * 1000 px tall, or with `zoom` up to 2400 px for the zoom dialog.
 */
export function cardPhotoUrl(card: { photoId: string }, side: CardSide, zoom = false): string {
  return `${PROJECT_SETTINGS.photosUrl}${encodeURIComponent(card.photoId)}/${side}${zoom ? '-zoom' : ''}.jpg`;
}

/** PSA's page verifying a cert number, showing the card's grade and population. */
export function psaCertUrl(certNumber: string): string {
  return `https://www.psacard.com/cert/${encodeURIComponent(certNumber)}/psa`;
}

@Service()
export class CardService {
  private readonly http = inject(HttpClient);
  private generation = 0;
  readonly state = signal<CardState>('idle');
  readonly cards = signal<Card[]>([]);
  readonly error = signal('');
  readonly saving = signal(false);
  readonly saveError = signal('');

  async load(): Promise<void> {
    const generation = ++this.generation;
    this.state.set('loading');
    this.error.set('');
    try {
      const headers = await this.authHeaders();
      if (generation !== this.generation) return;
      const cards = await firstValueFrom(this.http.get<Card[]>('/api/cards', { headers }));
      if (generation !== this.generation) return;
      this.cards.set(cards);
      this.state.set('ready');
    } catch (error) {
      if (generation !== this.generation) return;
      console.error('Could not load the cards', error);
      this.error.set(error instanceof HttpErrorResponse && error.status === 401
        ? SESSION_ERROR
        : 'Could not load the cards. Please try again.');
      this.state.set('error');
    }
  }

  /** Saves an admin's edit and shows it in place; resolves to whether it was saved. */
  async save(id: number, update: CardUpdate): Promise<boolean> {
    return this.write(async (headers) => {
      const saved = await firstValueFrom(this.http.put<Card>(`/api/cards/${id}`, update, { headers }));
      return (cards) => cards.map((card) => (card.id === id ? saved : card));
    });
  }

  /** Adds an ungraded card at the end of the list; resolves to whether it was added. */
  async add(details: CardUpdate): Promise<boolean> {
    return this.write(async (headers) => {
      const added = await firstValueFrom(this.http.post<Card>('/api/cards', details, { headers }));
      return (cards) => [...cards, added];
    });
  }

  /** Deletes an ungraded card; resolves to whether it was deleted. */
  async delete(id: number): Promise<boolean> {
    return this.write(async (headers) => {
      await firstValueFrom(this.http.delete<void>(`/api/cards/${id}`, { headers }));
      return (cards) => cards.filter((card) => card.id !== id);
    });
  }

  clearSaveError(): void {
    this.saveError.set('');
  }

  reset(): void {
    this.generation++;
    this.cards.set([]);
    this.error.set('');
    this.saving.set(false);
    this.saveError.set('');
    this.state.set('idle');
  }

  /** Runs one admin change at a time, applying the returned update to the list once the API has made it. */
  private async write(change: (headers: HttpHeaders) => Promise<(cards: Card[]) => Card[]>): Promise<boolean> {
    if (this.saving()) return false;
    const generation = this.generation;
    this.saving.set(true);
    this.saveError.set('');
    try {
      const headers = await this.authHeaders();
      if (generation !== this.generation) return false;
      const apply = await change(headers);
      if (generation !== this.generation) return false;
      this.cards.update(apply);
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      console.error('Could not save the card', error);
      this.saveError.set(this.saveErrorMessage(error));
      return false;
    } finally {
      if (generation === this.generation) this.saving.set(false);
    }
  }

  private saveErrorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 401) return SESSION_ERROR;
      if (error.status === 403) return 'Only admins can change cards.';
      if (error.status === 404) return 'This card no longer exists. Reload the page.';
      if (error.status === 409) return 'Another card already has this cert number.';
    }
    return 'Could not save the card. Please try again.';
  }

  private async authHeaders(): Promise<HttpHeaders> {
    const session = await fetchAuthSession();
    const token = session.tokens?.idToken;
    if (!token) throw new Error('No Cognito identity token is available.');
    return new HttpHeaders({ Authorization: `Bearer ${token.toString()}` });
  }
}
