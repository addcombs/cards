// Tests for the gate (gate.js), with a generated signing key standing in for Cognito's.
// Run: npm test (in infra\)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGate, parseCookies } = require('./gate');

const config = {
  region: 'us-east-2', userPoolId: 'us-east-2_pool', clientId: 'client', cognitoDomain: 'signin.example',
  host: 'site.example', siteName: 'Site <One>', primary: '#123456',
};
const issuer = 'https://cognito-idp.us-east-2.amazonaws.com/us-east-2_pool';
const prefix = 'CognitoIdentityServiceProvider.client';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const NOW = 1_800_000_000_000;

function jwt(claims, key = privateKey) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url');
  return `${head}.${body}.${signature}`;
}
const idToken = (extra = {}) => jwt({ iss: issuer, aud: 'client', token_use: 'id', email: 'a@example.com', exp: NOW / 1000 + 3600, ...extra });
const accessToken = jwt({ username: 'user-1', token_use: 'access' });

/** A fetch that serves the JWKS and answers token requests with `tokens` (or a 400 when null). */
function fakeFetch(tokens) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, body: init?.body });
    if (url.endsWith('/.well-known/jwks.json')) return { ok: true, json: async () => ({ keys: [jwk] }) };
    if (url === 'https://signin.example/oauth2/token') return tokens ? { ok: true, json: async () => tokens } : { ok: false, status: 400 };
    if (url === 'https://signin.example/oauth2/revoke') return { ok: true };
    throw new Error(`unexpected ${url}`);
  };
  return { impl, calls };
}

function request(uri, cookies = {}, extra = {}) {
  const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  return { uri, method: 'GET', querystring: '', headers: cookie ? { cookie: [{ key: 'Cookie', value: cookie }] } : {}, ...extra };
}
const session = (token, refresh) => ({
  [`${prefix}.LastAuthUser`]: 'user-1',
  [`${prefix}.user-1.idToken`]: token,
  ...(refresh ? { [`${prefix}.user-1.refreshToken`]: refresh } : {}),
});
const setCookies = (response) => (response.headers['set-cookie'] ?? []).map((c) => c.value);

test('lets an approved, signed-in user through untouched', async () => {
  const gate = createGate(config, fakeFetch(null).impl, () => NOW);
  for (const group of ['members', 'admins']) {
    const req = request('/index.html', session(idToken({ 'cognito:groups': [group] })));
    assert.equal(await gate(req), req);
  }
});

test('sends a signed-out page load to Cognito with PKCE and refuses other requests', async () => {
  const gate = createGate(config, fakeFetch(null).impl, () => NOW);
  const response = await gate(request('/', {}, { querystring: 'access' }));
  assert.equal(response.status, '302');
  const location = new URL(response.headers.location[0].value);
  assert.equal(location.origin + location.pathname, 'https://signin.example/oauth2/authorize');
  assert.equal(location.searchParams.get('redirect_uri'), 'https://site.example/auth/callback');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  const state = setCookies(response)[0];
  assert.match(state, /^site-sign-in=.*; Path=\/auth\/; Max-Age=600; Secure; SameSite=Lax$/);
  const saved = JSON.parse(Buffer.from(decodeURIComponent(state.split(';')[0].split('=')[1]), 'base64url').toString());
  assert.equal(saved.state, location.searchParams.get('state'));
  assert.equal(saved.returnTo, '/?access');
  assert.equal(crypto.createHash('sha256').update(saved.verifier).digest('base64url'), location.searchParams.get('code_challenge'));

  const script = await gate(request('/main.js', {}, { headers: { 'sec-fetch-mode': [{ value: 'no-cors' }] } }));
  assert.equal(script.status, '401');
});

test('rejects tokens with a bad signature, issuer, audience or type', async () => {
  const gate = createGate(config, fakeFetch(null).impl, () => NOW);
  const { privateKey: otherKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const groups = { 'cognito:groups': ['members'] };
  for (const token of [
    jwt({ iss: issuer, aud: 'client', token_use: 'id', exp: NOW / 1000 + 3600, ...groups }, otherKey),
    idToken({ ...groups, iss: 'https://evil.example' }),
    idToken({ ...groups, aud: 'other' }),
    idToken({ ...groups, token_use: 'access' }),
    'not-a-token',
  ]) {
    const response = await gate(request('/', session(token)));
    assert.equal(response.status, '302', token);
    assert.match(response.headers.location[0].value, /^https:\/\/signin\.example\/oauth2\/authorize/);
  }
});

test('completes the callback: checks the state, exchanges the code and sets Amplify\'s cookies', async () => {
  const tokens = { id_token: idToken({ 'cognito:groups': ['members'] }), access_token: accessToken, refresh_token: 'refresh-1' };
  const fetch = fakeFetch(tokens);
  const gate = createGate(config, fetch.impl, () => NOW);
  const saved = Buffer.from(JSON.stringify({ state: 's1', verifier: 'v1', returnTo: '/?access' })).toString('base64url');

  const forged = await gate(request('/auth/callback', { 'site-sign-in': saved }, { querystring: 'code=c1&state=other' }));
  assert.equal(forged.status, '200');
  assert.match(forged.body, /Sign-in did not finish/);

  const response = await gate(request('/auth/callback', { 'site-sign-in': saved }, { querystring: 'code=c1&state=s1' }));
  assert.equal(response.status, '302');
  assert.equal(response.headers.location[0].value, '/?access');
  const body = new URLSearchParams(fetch.calls.find((c) => c.url.endsWith('/oauth2/token')).body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code_verifier'), 'v1');
  const cookies = setCookies(response);
  assert.ok(cookies.includes(`${prefix}.LastAuthUser=user-1; Domain=site.example; Path=/; Max-Age=2592000; Secure; SameSite=Lax`));
  for (const key of ['idToken', 'accessToken', 'refreshToken', 'clockDrift']) {
    assert.ok(cookies.some((c) => c.startsWith(`${prefix}.user-1.${key}=`)), key);
  }
});

test('never sends the callback anywhere but this site', async () => {
  const tokens = { id_token: idToken(), access_token: accessToken };
  const gate = createGate(config, fakeFetch(tokens).impl, () => NOW);
  for (const returnTo of ['//evil.example/', 'https://evil.example/', '/auth/signout']) {
    const saved = Buffer.from(JSON.stringify({ state: 's', verifier: 'v', returnTo })).toString('base64url');
    const response = await gate(request('/auth/callback', { 'site-sign-in': saved }, { querystring: 'code=c&state=s' }));
    assert.equal(response.headers.location[0].value, '/');
  }
});

test('refreshes an expired session, and one from before an approval', async () => {
  const approved = { id_token: idToken({ 'cognito:groups': ['members'] }), access_token: accessToken };
  const gate = createGate(config, fakeFetch(approved).impl, () => NOW);
  for (const token of [idToken({ 'cognito:groups': ['members'], exp: NOW / 1000 - 10 }), idToken()]) {
    const response = await gate(request('/cards', session(token, 'refresh-1'), { querystring: 'x=1' }));
    assert.equal(response.status, '302');
    assert.equal(response.headers.location[0].value, '/cards?x=1');
    const cookies = setCookies(response);
    assert.ok(cookies.some((c) => c.startsWith(`${prefix}.user-1.idToken=${approved.id_token}`)));
    assert.ok(cookies.some((c) => c.startsWith(`${prefix}.user-1.refreshToken=refresh-1`)), 'keeps the refresh token');
  }
});

test('shows a signed-in user who is not approved the waiting page, escaped', async () => {
  const waiting = { id_token: idToken({ email: '<b>a@example.com</b>' }), access_token: accessToken };
  const gate = createGate(config, fakeFetch(waiting).impl, () => NOW);
  const response = await gate(request('/', session(idToken(), 'refresh-1')));
  assert.equal(response.status, '403');
  assert.match(response.body, /Waiting for approval/);
  assert.match(response.body, /&#60;b&#62;a@example\.com/);
  assert.match(response.body, /Site &#60;One&#62;/);
  assert.doesNotMatch(response.body, /<b>a@/);

  const failedRefresh = createGate(config, fakeFetch(null).impl, () => NOW);
  assert.equal((await failedRefresh(request('/', session(idToken(), 'bad')))).status, '403');
});

test('signs out: revokes the session, clears the cookies and goes to Cognito\'s logout', async () => {
  const fetch = fakeFetch(null);
  const gate = createGate(config, fetch.impl, () => NOW);
  const response = await gate(request('/auth/signout', session(idToken(), 'r')));
  const revoke = fetch.calls.find((c) => c.url.endsWith('/oauth2/revoke'));
  assert.equal(new URLSearchParams(revoke.body).get('token'), 'r');
  const location = new URL(response.headers.location[0].value);
  assert.equal(location.origin + location.pathname, 'https://signin.example/logout');
  assert.equal(location.searchParams.get('logout_uri'), 'https://site.example/');
  const cookies = setCookies(response);
  assert.ok(cookies.includes(`${prefix}.LastAuthUser=; Domain=site.example; Path=/; Max-Age=0; Secure; SameSite=Lax`));
  assert.ok(cookies.some((c) => c.startsWith(`${prefix}.user-1.refreshToken=; `)));
});

test('reads cookies the way the browser sends them', () => {
  assert.deepEqual(parseCookies([{ value: 'a=1; b=x%3Dy; a=2' }, { value: 'c=%E0%A4%A' }]), { a: '1', b: 'x=y', c: '%E0%A4%A' });
});
