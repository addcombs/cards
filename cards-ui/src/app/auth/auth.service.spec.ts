import { vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  configure: vi.fn(),
  setKeyValueStorage: vi.fn(),
  listen: vi.fn(),
  fetchAuthSession: vi.fn(),
  signInWithRedirect: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock('aws-amplify', () => ({ Amplify: { configure: mocks.configure } }));
vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: mocks.fetchAuthSession,
  signInWithRedirect: mocks.signInWithRedirect,
  signOut: mocks.signOut,
}));
vi.mock('aws-amplify/auth/cognito', () => ({
  cognitoUserPoolsTokenProvider: { setKeyValueStorage: mocks.setKeyValueStorage },
}));
vi.mock('aws-amplify/utils', () => ({
  Hub: { listen: mocks.listen },
  sessionStorage: { kind: 'session' },
  CookieStorage: class { constructor(readonly options: unknown) {} },
}));
import { AUTH_CONFIG } from './auth.config';
import { AuthService, behindGate } from './auth.service';
import { PROJECT_SETTINGS } from '../project.settings';

describe('AuthService', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.assign(AUTH_CONFIG, {
      userPoolId: 'test_pool',
      userPoolClientId: 'test_client',
      domain: 'example.auth.test',
      redirectSignIn: ['http://localhost:4200/'],
      redirectSignOut: ['http://localhost:4200/'],
    });
    window.sessionStorage.clear();
    PROJECT_SETTINGS.restricted = false;
    mocks.fetchAuthSession.mockResolvedValue({});
    mocks.signInWithRedirect.mockResolvedValue(undefined);
    mocks.signOut.mockResolvedValue(undefined);
  });

  afterEach(() => window.history.replaceState({}, '', '/'));

  it('starts signed out when there is no session', async () => {
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedOut'));
    expect(mocks.setKeyValueStorage).toHaveBeenCalledOnce();
    expect(mocks.configure).toHaveBeenCalledOnce();
  });

  it('does not initialize Cognito when new-app configuration is missing', async () => {
    AUTH_CONFIG.userPoolId = '';
    const service = new AuthService();
    expect(service.status()).toBe('notConfigured');
    expect(mocks.configure).not.toHaveBeenCalled();
    expect(mocks.fetchAuthSession).not.toHaveBeenCalled();
  });

  it('restores a signed-in user and displays their email', async () => {
    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { email: 'user@example.com', given_name: ' Alex ' } } },
    });
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedIn'));
    expect(service.email()).toBe('user@example.com');
    expect(service.firstName()).toBe('Alex');
    expect(service.isAdmin()).toBe(false);
  });

  it('recognizes members of the admins group', async () => {
    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { email: 'user@example.com', 'cognito:groups': ['admins'] } } },
    });
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedIn'));
    expect(service.isAdmin()).toBe(true);
    await service.signOut();
    expect(service.isAdmin()).toBe(false);
  });

  it('starts sign-in and signs out through Cognito', async () => {
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedOut'));
    await service.signIn();
    const nonce = window.sessionStorage.getItem('cards.auth.nonce');
    expect(nonce).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.signInWithRedirect).toHaveBeenCalledWith({ options: { nonce } });
    await service.signOut();
    expect(mocks.signInWithRedirect).toHaveBeenCalledOnce();
    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(service.status()).toBe('signedOut');
    expect(window.sessionStorage.getItem('cards.auth.nonce')).toBeNull();
  });

  it('keeps the first name empty when it is absent from the session', async () => {
    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { email: 'user@example.com' } } },
    });
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedIn'));
    expect(service.firstName()).toBe('');
  });

  it('accepts a matching login nonce and clears it', async () => {
    window.sessionStorage.setItem('cards.auth.nonce', 'expected');
    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { nonce: 'expected' } } },
    });
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedIn'));
    expect(window.sessionStorage.getItem('cards.auth.nonce')).toBeNull();
  });

  it('blocks an unexpected login nonce until the session is cleared', async () => {
    window.sessionStorage.setItem('cards.auth.nonce', 'expected');
    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { nonce: 'unexpected' } } },
    });
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('invalid'));
    expect(window.sessionStorage.getItem('cards.auth.nonce')).toBe('expected');
    await service.signOut();
    expect(window.sessionStorage.getItem('cards.auth.nonce')).toBeNull();
  });

  it('shows errors when sign-in or session restoration fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.fetchAuthSession.mockRejectedValue(new Error('session failed'));
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedOut'));
    expect(service.error()).toContain('Could not restore');
    mocks.signInWithRedirect.mockRejectedValue(new Error('redirect failed'));
    await service.signIn();
    expect(service.error()).toContain('Could not start sign-in');
    expect(service.busy()).toBe(false);
    vi.restoreAllMocks();
  });

  it('waits for the code exchange when returning from Cognito, keeping the nonce', async () => {
    window.history.replaceState({}, '', '/?code=abc&state=xyz');
    window.sessionStorage.setItem('cards.auth.nonce', 'expected');
    const service = new AuthService();
    await vi.waitFor(() => expect(mocks.fetchAuthSession).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(service.status()).toBe('loading');
    expect(window.sessionStorage.getItem('cards.auth.nonce')).toBe('expected');

    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { email: 'user@example.com', nonce: 'expected' } } },
    });
    const listener = mocks.listen.mock.calls[0][1];
    listener({ payload: { event: 'signInWithRedirect' } });
    await vi.waitFor(() => expect(service.status()).toBe('signedIn'));
    expect(service.email()).toBe('user@example.com');
    expect(window.sessionStorage.getItem('cards.auth.nonce')).toBeNull();
  });

  it('stops waiting when the code exchange fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.history.replaceState({}, '', '/?code=abc&state=xyz');
    const service = new AuthService();
    await vi.waitFor(() => expect(mocks.fetchAuthSession).toHaveBeenCalledOnce());
    const listener = mocks.listen.mock.calls[0][1];
    listener({ payload: { event: 'signInWithRedirect_failure', data: { error: 'failed' } } });
    expect(service.status()).toBe('signedOut');
    expect(service.error()).toContain('Sign-in failed');
    vi.restoreAllMocks();
  });

  it('on a restricted site, lets in only members and admins', async () => {
    PROJECT_SETTINGS.restricted = true;
    mocks.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { payload: { email: 'new@example.com' } } } });
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('notApproved'));
    expect(service.email()).toBe('new@example.com');
    // Locally there is no gate, so the session stays in session storage.
    expect(mocks.setKeyValueStorage).toHaveBeenCalledWith({ kind: 'session' });

    mocks.fetchAuthSession.mockResolvedValue({
      tokens: { idToken: { payload: { email: 'new@example.com', 'cognito:groups': ['members'] } } },
    });
    await service.checkApproval();
    expect(mocks.fetchAuthSession).toHaveBeenLastCalledWith({ forceRefresh: true });
    expect(service.status()).toBe('signedIn');
    expect(service.isAdmin()).toBe(false);
    expect(service.busy()).toBe(false);
  });

  it('puts a restricted site behind its gate except locally', () => {
    expect(behindGate(true, 'cards.acombs-dev.com')).toBe(true);
    expect(behindGate(true, 'localhost')).toBe(false);
    expect(behindGate(true, '127.0.0.1')).toBe(false);
    expect(behindGate(false, 'cards.acombs-dev.com')).toBe(false);
  });

  it('surfaces errors returned by the OAuth redirect', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = new AuthService();
    await vi.waitFor(() => expect(service.status()).toBe('signedOut'));
    const listener = mocks.listen.mock.calls[0][1];
    listener({ payload: { event: 'signInWithRedirect_failure', data: { error: 'failed' } } });
    expect(service.error()).toContain('Sign-in failed');
    expect(service.status()).toBe('signedOut');
    vi.restoreAllMocks();
  });
});
