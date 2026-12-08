import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MATERIAL_ANIMATIONS } from '@angular/material/core';
import { MatDialog } from '@angular/material/dialog';
import { AuthService } from '../../auth/auth.service';
import { Card, CardService } from './card.service';
import { CardFilters, CardTableComponent, matchesFilters, sortCards } from './card-table';

const card = (id: number, overrides: Partial<Card> = {}): Card => ({
  id, graded: false, certNumber: null, grade: null, sport: 'Baseball', year: 1990, setName: 'Topps', cardNumber: String(id),
  player: `Player ${id}`, variety: null, condition: null, quantity: 1, value: null, notes: null, ebayUrl: null, photoId: null,
  ...overrides,
});
const graded = (id: number, overrides: Partial<Card> = {}): Card =>
  card(id, { graded: true, photoId: String(9400 + id), certNumber: String(9400 + id), grade: 'NM-MT 8', ...overrides });

describe('card table filters and sorting', () => {
  const none: CardFilters = { search: '', sport: '', graded: '', condition: '', listing: '', yearFrom: null, yearTo: null };

  it('matches every word of the search in the player, set, number, variety, grade, cert or notes, ignoring case', () => {
    const jordan = card(1, { player: 'Michael Jordan', setName: 'Fleer', notes: 'Sharp corners' });
    expect(matchesFilters(jordan, { ...none, search: 'jordan fleer' })).toBe(true);
    expect(matchesFilters(jordan, { ...none, search: 'SHARP' })).toBe(true);
    expect(matchesFilters(jordan, { ...none, search: 'jordan topps' })).toBe(false);
    expect(matchesFilters(graded(2), { ...none, search: '9402 nm-mt' })).toBe(true);
  });

  it('filters by sport, graded, condition, eBay listing and an inclusive year range', () => {
    const listed = card(1, { sport: 'Hockey', condition: 'Mint', year: 1985, ebayUrl: 'https://www.ebay.com/itm/1' });
    expect(matchesFilters(listed, { ...none, sport: 'Hockey', graded: 'ungraded', condition: 'Mint', listing: 'listed', yearFrom: 1985, yearTo: 1985 })).toBe(true);
    expect(matchesFilters(listed, { ...none, sport: 'Baseball' })).toBe(false);
    expect(matchesFilters(listed, { ...none, graded: 'graded' })).toBe(false);
    expect(matchesFilters(graded(2), { ...none, graded: 'graded' })).toBe(true);
    expect(matchesFilters(graded(2), { ...none, graded: 'ungraded' })).toBe(false);
    expect(matchesFilters(listed, { ...none, condition: 'Good' })).toBe(false);
    expect(matchesFilters(listed, { ...none, listing: 'unlisted' })).toBe(false);
    expect(matchesFilters(listed, { ...none, yearFrom: 1986 })).toBe(false);
    expect(matchesFilters(listed, { ...none, yearTo: 1984 })).toBe(false);
  });

  it('sorts grades by number, conditions best first, numbers numerically and cards without a value last', () => {
    const cards = [
      card(1, { condition: 'Good', cardNumber: '10', value: 5 }),
      card(2, { condition: null, cardNumber: '9', value: null }),
      card(3, { condition: 'Mint', cardNumber: '100', value: 2, quantity: 5 }),
      graded(4, { grade: 'GEM MT 10', cardNumber: '11' }),
      graded(5, { grade: 'EX 5', cardNumber: '12' }),
    ];
    expect(sortCards(cards, { active: 'grade', direction: 'desc' }).map((c) => c.id)).toEqual([4, 5, 1, 2, 3]);
    expect(sortCards(cards, { active: 'condition', direction: 'asc' }).map((c) => c.id)).toEqual([3, 1, 2, 4, 5]);
    expect(sortCards(cards, { active: 'cardNumber', direction: 'asc' }).map((c) => c.id)).toEqual([2, 1, 4, 5, 3]);
    expect(sortCards(cards, { active: 'value', direction: 'desc' }).map((c) => c.id)).toEqual([1, 3, 2, 4, 5]);
    expect(sortCards(cards, { active: 'total', direction: 'desc' }).map((c) => c.id)).toEqual([3, 1, 2, 4, 5]);
    expect(sortCards(cards, { active: 'value', direction: '' })).toBe(cards);
  });
});

describe('CardTableComponent', () => {
  const auth = { isAdmin: signal(false) };
  const service = {
    state: signal<'idle' | 'loading' | 'ready' | 'error'>('ready'),
    cards: signal<Card[]>([]),
    error: signal(''),
    saving: signal(false),
    saveError: signal(''),
    load: vi.fn(),
    save: vi.fn(async () => true),
    add: vi.fn(async () => true),
    delete: vi.fn(async () => true),
    clearSaveError: vi.fn(),
  };
  let fixture: ComponentFixture<CardTableComponent>;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const players = (): string[] =>
    Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('td.table-player')).map((td) => td.textContent!.trim());
  const summary = (): string => fixture.nativeElement.querySelector('.table-summary').textContent.replace(/\s+/g, ' ').trim();
  const button = (text: string) =>
    Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button')).find((b) => b.textContent!.includes(text))!;

  beforeEach(async () => {
    vi.clearAllMocks();
    auth.isAdmin.set(false);
    service.state.set('ready');
    service.saving.set(false);
    service.saveError.set('');
    service.cards.set([
      card(1, { player: 'Wayne Gretzky', sport: 'Hockey', year: 1979, value: 400, quantity: 2, ebayUrl: 'https://www.ebay.com/itm/1' }),
      card(2, { player: 'Ken Griffey Jr.', year: 1989, condition: 'Near Mint', value: 25.5, photoId: 'ungraded-2' }),
      card(3, { player: 'Rickey Henderson', year: 1980 }),
      graded(4, { player: 'Derek Jeter', year: 1993 }),
    ]);
    await TestBed.configureTestingModule({
      imports: [CardTableComponent],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: CardService, useValue: service },
        { provide: MATERIAL_ANIMATIONS, useValue: { animationsDisabled: true } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CardTableComponent);
    fixture.componentRef.setInput('sport', 'Baseball');
    await render();
  });

  afterEach(() => TestBed.inject(MatDialog).closeAll());

  it("starts on its sport's graded and ungraded cards, oldest first, with their copies and estimated total", () => {
    expect(players()).toEqual(['Rickey Henderson', 'Ken Griffey Jr.', 'Derek Jeter']);
    expect(summary()).toBe('Showing 3 of 4 cards · 3 copies · $25.50 estimated');
    // Cards with photos get a thumbnail to zoom; graded ones link their grade to PSA.
    const thumbs = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('button.table-thumb'));
    expect(thumbs.map((thumb) => thumb.getAttribute('aria-label')))
      .toEqual(['Zoom Ken Griffey Jr., 1989 Topps #2', 'Zoom Derek Jeter, 1993 Topps #4']);
    const grade: HTMLAnchorElement = fixture.nativeElement.querySelector('a.table-link');
    expect(grade.getAttribute('href')).toBe('https://www.psacard.com/cert/9404/psa');
    expect(grade.textContent!.replace(/\s+/g, ' ').trim()).toBe('PSA NM-MT 8, cert 9404 (opens in a new tab)');
    // Clearing the filters keeps the sport.
    expect(button('Clear filters').disabled).toBe(true);
  });

  it('filters by search text and clears back to its sport', async () => {
    const search: HTMLInputElement = fixture.nativeElement.querySelector('input[type="search"]');
    search.value = 'griffey';
    search.dispatchEvent(new Event('input'));
    await render();
    expect(players()).toEqual(['Ken Griffey Jr.']);
    expect(summary()).toBe('Showing 1 of 4 cards · 1 copy · $25.50 estimated');

    search.value = 'nobody';
    search.dispatchEvent(new Event('input'));
    await render();
    expect(fixture.nativeElement.textContent).toContain('No cards match these filters.');

    button('Clear filters').click();
    await render();
    expect(players().length).toBe(3);
    expect(search.value).toBe('');
  });

  it('shows every sport once All sports is chosen', async () => {
    fixture.nativeElement.querySelector('mat-select').click();
    await render();
    Array.from<HTMLElement>(document.querySelectorAll('mat-option')).find((o) => o.textContent!.trim() === 'All sports')!.click();
    await render();
    expect(players()).toEqual(['Wayne Gretzky', 'Rickey Henderson', 'Ken Griffey Jr.', 'Derek Jeter']);
    expect(summary()).toBe('Showing 4 of 4 cards · 5 copies · $825.50 estimated');
  });

  it('sorts by a column when its header is selected', async () => {
    const header = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('th')).find((th) => th.textContent!.trim() === 'Player')!;
    header.querySelector<HTMLElement>('.mat-sort-header-container')!.click();
    await render();
    expect(players()).toEqual(['Derek Jeter', 'Ken Griffey Jr.', 'Rickey Henderson']);
  });

  it("gives only admins the add and edit buttons, and adds an ungraded card of the table's sport", async () => {
    expect(fixture.nativeElement.querySelector('.table-add')).toBeNull();
    expect(fixture.nativeElement.querySelector('button[aria-label^="Edit "]')).toBeNull();
    auth.isAdmin.set(true);
    await render();
    expect(fixture.nativeElement.querySelectorAll('button[aria-label^="Edit "]').length).toBe(3);

    fixture.nativeElement.querySelector('.table-add').click();
    await render();
    const dialog = document.querySelector<HTMLElement>('mat-dialog-container')!;
    expect(dialog.querySelector('h1')!.textContent).toBe('Add ungraded card');
    expect(dialog.querySelector('mat-select[formcontrolname="sport"]')!.textContent).toContain('Baseball');
    const type = (name: string, value: string) => {
      const input = dialog.querySelector<HTMLInputElement>(`[formcontrolname="${name}"]`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    type('player', ' Cal Ripken Jr. ');
    type('year', '1982');
    type('setName', 'Topps Traded');
    type('cardNumber', '98T');
    type('value', '40');
    dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await render();
    expect(service.save).not.toHaveBeenCalled();
    expect(service.add).toHaveBeenCalledWith({
      certNumber: null, grade: null, player: 'Cal Ripken Jr.', sport: 'Baseball', year: 1982, setName: 'Topps Traded',
      cardNumber: '98T', variety: null, condition: null, quantity: 1, value: 40, ebayUrl: null, notes: null, hasPhotos: false,
    });
  });

  it('edits a graded card in the graded dialog, which cannot delete it', async () => {
    auth.isAdmin.set(true);
    await render();
    fixture.nativeElement.querySelector('button[aria-label="Edit Derek Jeter, 1993 Topps #4"]').click();
    await render();
    const dialog = document.querySelector<HTMLElement>('mat-dialog-container')!;
    expect(dialog.querySelector('h1')!.textContent).toBe('Edit card');
    expect(dialog.querySelector('button.card-edit-delete')).toBeNull();
  });

  it('asks an admin to confirm before deleting an ungraded card', async () => {
    auth.isAdmin.set(true);
    await render();
    fixture.nativeElement.querySelector('button[aria-label="Edit Rickey Henderson, 1980 Topps #3"]').click();
    await render();
    const dialog = document.querySelector<HTMLElement>('mat-dialog-container')!;
    expect(dialog.querySelector('h1')!.textContent).toBe('Edit ungraded card');
    expect(dialog.textContent).toContain('ungraded-3-front.jpg and ungraded-3-back.jpg');
    const remove = dialog.querySelector<HTMLButtonElement>('button.card-edit-delete')!;
    remove.click();
    await render();
    expect(service.delete).not.toHaveBeenCalled();
    expect(remove.textContent!.trim()).toBe('Confirm delete');
    remove.click();
    await render();
    expect(service.delete).toHaveBeenCalledWith(3);
  });

  it('offers a retry when loading fails', async () => {
    service.state.set('error');
    service.error.set('Could not load the cards. Please try again.');
    await render();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent.trim()).toBe('Could not load the cards. Please try again.');
    fixture.nativeElement.querySelector('button').click();
    expect(service.load).toHaveBeenCalledOnce();
  });
});
