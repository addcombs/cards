import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fetchAuthSession: vi.fn() }));
vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: mocks.fetchAuthSession }));

import { AccessService, Person } from './access.service';

describe('AccessService', () => {
  let service: AccessService;
  let http: HttpTestingController;
  const jane: Person = { username: 'u-jane', email: 'jane@example.com', firstName: 'Jane', createdAt: '2026-12-01T00:00:00Z', admin: false };
  const admin: Person = { username: 'u-admin', email: 'admin@example.com', firstName: null, createdAt: null, admin: true };
  const zed: Person = { username: 'u/zed', email: 'zed@example.com', firstName: null, createdAt: null, admin: false };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.fetchAuthSession.mockResolvedValue({ tokens: { idToken: 'id-token' } });
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(AccessService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
      vi.restoreAllMocks();
    }
  });

  async function loaded(): Promise<void> {
    const loading = service.load();
    const requests = await vi.waitFor(() => http.expectOne('/api/access/requests'));
    expect(requests.request.headers.get('Authorization')).toBe('Bearer id-token');
    requests.flush([jane]);
    (await vi.waitFor(() => http.expectOne('/api/access/people'))).flush([admin, zed]);
    await loading;
  }

  it('loads the requests and the people with access', async () => {
    await loaded();
    expect(service.state()).toBe('ready');
    expect(service.requests()).toEqual([jane]);
    expect(service.people()).toEqual([admin, zed]);
  });

  it('moves an approved request to the people, in email order', async () => {
    await loaded();
    const approving = service.approve(jane);
    const post = await vi.waitFor(() => http.expectOne('/api/access/requests/u-jane/approve'));
    expect(post.request.method).toBe('POST');
    expect(service.busy()).toBe('u-jane');
    post.flush(jane);
    expect(await approving).toBe(true);
    expect(service.requests()).toEqual([]);
    expect(service.people().map((p) => p.email)).toEqual(['admin@example.com', 'jane@example.com', 'zed@example.com']);
    expect(service.busy()).toBeNull();
  });

  it('rejects, changes admins and removes people', async () => {
    await loaded();
    const rejecting = service.reject(jane);
    (await vi.waitFor(() => http.expectOne({ method: 'POST', url: '/api/access/requests/u-jane/reject' }))).flush(null, { status: 204, statusText: 'No Content' });
    expect(await rejecting).toBe(true);
    expect(service.requests()).toEqual([]);

    const promoting = service.setAdmin(zed, true);
    (await vi.waitFor(() => http.expectOne({ method: 'PUT', url: '/api/access/people/u%2Fzed/admin' }))).flush({ ...zed, admin: true });
    await promoting;
    expect(service.people().find((p) => p.username === 'u/zed')?.admin).toBe(true);

    const removing = service.remove(zed);
    (await vi.waitFor(() => http.expectOne({ method: 'DELETE', url: '/api/access/people/u%2Fzed' }))).flush(null, { status: 204, statusText: 'No Content' });
    await removing;
    expect(service.people()).toEqual([admin]);
  });

  it('shows the reason for a refused change and keeps the lists', async () => {
    await loaded();
    const removing = service.setAdmin(admin, false);
    (await vi.waitFor(() => http.expectOne({ method: 'DELETE', url: '/api/access/people/u-admin/admin' })))
      .flush({ detail: 'The site needs at least one admin.' }, { status: 409, statusText: 'Conflict' });
    expect(await removing).toBe(false);
    expect(service.error()).toBe('The site needs at least one admin.');
    expect(service.people()).toEqual([admin, zed]);
  });

  it('reports a failed load', async () => {
    const loading = service.load();
    (await vi.waitFor(() => http.expectOne('/api/access/requests'))).flush(null, { status: 403, statusText: 'Forbidden' });
    const people = http.match('/api/access/people');
    people.forEach((request) => request.flush([]));
    await loading;
    expect(service.state()).toBe('error');
    expect(service.error()).toBe('Only admins can manage access.');
  });
});
