import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fetchAuthSession: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: mocks.fetchAuthSession }));

import { Card, CardService, CardUpdate, cardPhotoUrl } from './card.service';
import { PROJECT_SETTINGS } from '../../project.settings';

describe('CardService', () => {
  let service: CardService;
  let http: HttpTestingController;
  const card: Card = {
    id: 3, photoId: '94481237', graded: true, certNumber: '94481237', sport: 'Basketball', year: 1992, setName: 'Topps Gold',
    cardNumber: '141', player: 'Michael Jordan', variety: null, grade: 'EX-MT 6', ebayUrl: null,
    condition: null, quantity: 1, value: null, notes: null,
  };
  const updateOf = ({ id: _id, photoId: _photoId, graded: _graded, ...details }: Card): CardUpdate => ({ ...details, hasPhotos: true });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fetchAuthSession.mockResolvedValue({ tokens: { idToken: 'id-token' } });
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(CardService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('loads the cards with an identity token', async () => {
    const loading = service.load();
    expect(service.state()).toBe('loading');
    const get = await vi.waitFor(() => http.expectOne('/api/cards'));
    expect(get.request.headers.get('Authorization')).toBe('Bearer id-token');
    get.flush([card]);
    await loading;
    expect(service.state()).toBe('ready');
    expect(service.cards()).toEqual([card]);
    service.reset();
    expect(service.state()).toBe('idle');
    expect(service.cards()).toEqual([]);
  });

  it('reports a failed load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const loading = service.load();
    (await vi.waitFor(() => http.expectOne('/api/cards'))).flush(null, { status: 500, statusText: 'Server Error' });
    await loading;
    expect(service.state()).toBe('error');
    expect(service.error()).toBe('Could not load the cards. Please try again.');
  });

  it('saves an edit and shows it in place', async () => {
    service.cards.set([card, { ...card, id: 4, photoId: 'other' }]);
    const update = updateOf({ ...card, player: 'M. Jordan' });
    const saving = service.save(3, update);
    expect(service.saving()).toBe(true);
    const put = await vi.waitFor(() => http.expectOne('/api/cards/3'));
    expect(put.request.method).toBe('PUT');
    expect(put.request.headers.get('Authorization')).toBe('Bearer id-token');
    expect(put.request.body).toEqual(update);
    put.flush({ ...card, player: 'M. Jordan' });
    expect(await saving).toBe(true);
    expect(service.saving()).toBe(false);
    expect(service.cards().map((c) => c.player)).toEqual(['M. Jordan', 'Michael Jordan']);
  });

  it('explains a rejected edit and keeps the card as it was', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    service.cards.set([card]);
    const update = updateOf(card);
    for (const [status, message] of [
      [403, 'Only admins can change cards.'],
      [409, 'Another card already has this cert number.'],
      [500, 'Could not save the card. Please try again.'],
    ] as const) {
      const saving = service.save(3, update);
      (await vi.waitFor(() => http.expectOne('/api/cards/3'))).flush(null, { status, statusText: 'Error' });
      expect(await saving).toBe(false);
      expect(service.saveError()).toBe(message);
    }
    expect(service.cards()).toEqual([card]);
    expect(service.saving()).toBe(false);
  });

  it('adds an ungraded card at the end of the list and deletes one', async () => {
    const ungraded: Card = { ...card, id: 8, photoId: null, graded: false, certNumber: null, grade: null, condition: 'Excellent' };
    service.cards.set([card]);
    const adding = service.add(updateOf(ungraded));
    const post = await vi.waitFor(() => http.expectOne({ method: 'POST', url: '/api/cards' }));
    expect(post.request.body).toEqual(updateOf(ungraded));
    post.flush(ungraded);
    expect(await adding).toBe(true);
    expect(service.cards()).toEqual([card, ungraded]);

    const deleting = service.delete(8);
    (await vi.waitFor(() => http.expectOne({ method: 'DELETE', url: '/api/cards/8' }))).flush(null, { status: 204, statusText: 'No Content' });
    expect(await deleting).toBe(true);
    expect(service.cards()).toEqual([card]);
  });

  it('builds photo URLs on the photos host', () => {
    expect(cardPhotoUrl({ photoId: '94481237' }, 'front')).toBe(`${PROJECT_SETTINGS.photosUrl}94481237/front.jpg`);
    expect(cardPhotoUrl({ photoId: 'order-24358316-r01' }, 'back'))
      .toBe(`${PROJECT_SETTINGS.photosUrl}order-24358316-r01/back.jpg`);
    expect(cardPhotoUrl({ photoId: '94481237' }, 'back', true)).toBe(`${PROJECT_SETTINGS.photosUrl}94481237/back-zoom.jpg`);
  });
});
