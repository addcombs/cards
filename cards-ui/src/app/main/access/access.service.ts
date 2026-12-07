import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { inject, Service, signal } from '@angular/core';
import { fetchAuthSession } from 'aws-amplify/auth';
import { firstValueFrom } from 'rxjs';

/** Someone waiting for access, or someone with it (`admin` says which kind). From /api/access. */
export interface Person {
  username: string;
  email: string | null;
  firstName: string | null;
  createdAt: string | null;
  admin: boolean;
}

type AccessState = 'idle' | 'loading' | 'ready' | 'error';

/** A restricted site's access page, for admins: requests to approve or reject, and the people with access. */
@Service()
export class AccessService {
  private readonly http = inject(HttpClient);
  readonly state = signal<AccessState>('idle');
  readonly requests = signal<Person[]>([]);
  readonly people = signal<Person[]>([]);
  readonly error = signal('');
  /** The username whose change is being saved, if any. */
  readonly busy = signal<string | null>(null);

  async load(): Promise<void> {
    this.state.set('loading');
    this.error.set('');
    try {
      const headers = await this.authHeaders();
      const [requests, people] = await Promise.all([
        firstValueFrom(this.http.get<Person[]>('/api/access/requests', { headers })),
        firstValueFrom(this.http.get<Person[]>('/api/access/people', { headers })),
      ]);
      this.requests.set(requests);
      this.people.set(people);
      this.state.set('ready');
    } catch (error) {
      console.error('Could not load access requests', error);
      this.error.set(this.message(error, 'Could not load the access requests. Please try again.'));
      this.state.set('error');
    }
  }

  approve(person: Person): Promise<boolean> {
    return this.change(person, 'post', `/api/access/requests/${this.id(person)}/approve`, (approved: Person) => {
      this.requests.update((list) => list.filter((p) => p.username !== person.username));
      this.people.update((list) => [...list, approved].sort(byEmail));
    });
  }

  reject(person: Person): Promise<boolean> {
    return this.change(person, 'post', `/api/access/requests/${this.id(person)}/reject`, () =>
      this.requests.update((list) => list.filter((p) => p.username !== person.username)));
  }

  setAdmin(person: Person, admin: boolean): Promise<boolean> {
    return this.change(person, admin ? 'put' : 'delete', `/api/access/people/${this.id(person)}/admin`, (updated: Person) =>
      this.people.update((list) => list.map((p) => (p.username === person.username ? updated : p))));
  }

  remove(person: Person): Promise<boolean> {
    return this.change(person, 'delete', `/api/access/people/${this.id(person)}`, () =>
      this.people.update((list) => list.filter((p) => p.username !== person.username)));
  }

  private async change<T>(person: Person, method: 'post' | 'put' | 'delete', url: string, done: (result: T) => void): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(person.username);
    this.error.set('');
    try {
      const headers = await this.authHeaders();
      const result = await firstValueFrom(this.http.request<T>(method.toUpperCase(), url, { headers }));
      done(result);
      return true;
    } catch (error) {
      console.error('Could not change access', error);
      this.error.set(this.message(error, 'Could not save the change. Please try again.'));
      return false;
    } finally {
      this.busy.set(null);
    }
  }

  private id(person: Person): string {
    return encodeURIComponent(person.username);
  }

  private message(error: unknown, fallback: string): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 401) return 'Your session has expired. Reload the page.';
      if (error.status === 403) return 'Only admins can manage access.';
      if (error.status === 404) return 'That person no longer has an account. Reload the list.';
      if (error.status === 409) return typeof error.error?.detail === 'string' ? error.error.detail : 'That change conflicts with the current access. Reload the list.';
    }
    return fallback;
  }

  private async authHeaders(): Promise<HttpHeaders> {
    const session = await fetchAuthSession();
    const token = session.tokens?.idToken;
    if (!token) throw new Error('No Cognito identity token is available.');
    return new HttpHeaders({ Authorization: `Bearer ${token.toString()}` });
  }
}

function byEmail(a: Person, b: Person): number {
  return (a.email ?? '').localeCompare(b.email ?? '');
}
