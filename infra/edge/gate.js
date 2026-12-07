// The site's gate: a Lambda@Edge viewer-request function on every UI and file path of the
// distribution (not the API's, which checks tokens itself). Only people in an allowed Cognito group
// (members or admins) get anything; everyone else is sent to sign in, or shown a "waiting for
// approval" page.
//
// It runs the sign-in itself (Cognito's managed login, authorization code with PKCE) and keeps the
// tokens in cookies named the way Amplify's CookieStorage names them, so the UI's Amplify reads the
// same session, refreshes it, and sends the ID token to the API as before.
//   /auth/callback   Cognito's redirect back: exchanges the code for tokens and sets the cookies
//   /auth/signout    clears the cookies and signs out of Cognito, which comes back to /
// Lambda@Edge takes no environment variables, so the settings are in config.json beside this file,
// which infra\lib\app-stack.ts writes, and an SSM parameter (see loadGate). Node's crypto verifies
// the tokens; the AWS SDK comes with Lambda's Node.js runtime.
'use strict';
const crypto = require('node:crypto');

const ALLOWED_GROUPS = ['members', 'admins'];
const STATE_COOKIE = 'site-sign-in';
// Cognito's refresh tokens last 30 days by default; the cookies last as long.
const SESSION_SECONDS = 30 * 24 * 3600;

function createGate(config, fetchImpl = fetch, now = () => Date.now()) {
  const issuer = `https://cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`;
  const prefix = `CognitoIdentityServiceProvider.${config.clientId}`;
  const origin = `https://${config.host}`;
  const callbackUrl = `${origin}/auth/callback`;
  let keys = new Map();

  async function key(kid) {
    if (!keys.has(kid)) {
      const response = await fetchImpl(`${issuer}/.well-known/jwks.json`);
      if (!response.ok) throw new Error(`JWKS request failed: ${response.status}`);
      const body = await response.json();
      keys = new Map(body.keys.map((jwk) => [jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' })]));
    }
    return keys.get(kid);
  }

  /** The claims of a Cognito ID token for this client with a valid signature (expired or not), or null. */
  async function verify(token) {
    const parts = typeof token === 'string' ? token.split('.') : [];
    if (parts.length !== 3) return null;
    try {
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      if (header.alg !== 'RS256') return null;
      const publicKey = await key(header.kid);
      if (!publicKey) return null;
      const signed = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], 'base64url'));
      if (!signed) return null;
      const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
      if (claims.iss !== issuer || claims.token_use !== 'id' || claims.aud !== config.clientId || typeof claims.exp !== 'number') return null;
      return claims;
    } catch {
      return null;
    }
  }

  const fresh = (claims) => claims.exp > now() / 1000 + 30;
  const allowed = (claims) => {
    const groups = claims['cognito:groups'];
    return Array.isArray(groups) && groups.some((group) => ALLOWED_GROUPS.includes(group));
  };

  async function tokenRequest(form) {
    const response = await fetchImpl(`https://${config.cognitoDomain}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, ...form }).toString(),
    });
    if (!response.ok) return null;
    return response.json();
  }

  function cookie(name, value, maxAge, path = '/') {
    return { key: 'Set-Cookie', value: `${name}=${encodeURIComponent(value)}; Domain=${config.host}; Path=${path}; Max-Age=${maxAge}; Secure; SameSite=Lax` };
  }

  /** Amplify's cookies for a session: what CookieStorage would write after its own sign-in. */
  function sessionCookies(tokens, username) {
    const user = `${prefix}.${username}`;
    return [
      cookie(`${prefix}.LastAuthUser`, username, SESSION_SECONDS),
      cookie(`${user}.idToken`, tokens.id_token, SESSION_SECONDS),
      cookie(`${user}.accessToken`, tokens.access_token, SESSION_SECONDS),
      ...(tokens.refresh_token ? [cookie(`${user}.refreshToken`, tokens.refresh_token, SESSION_SECONDS)] : []),
      cookie(`${user}.clockDrift`, '0', SESSION_SECONDS),
    ];
  }

  function clearedCookies(username) {
    const names = [`${prefix}.LastAuthUser`];
    if (username) for (const key of ['idToken', 'accessToken', 'refreshToken', 'clockDrift', 'signInDetails', 'oauthMetadata']) names.push(`${prefix}.${username}.${key}`);
    return names.map((name) => cookie(name, '', 0));
  }

  /** The access token's username, which Amplify keys the session by. */
  function username(accessToken) {
    try {
      return JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString()).username;
    } catch {
      return null;
    }
  }

  function redirect(location, cookies = []) {
    return {
      status: '302',
      statusDescription: 'Found',
      headers: {
        location: [{ key: 'Location', value: location }],
        'cache-control': [{ key: 'Cache-Control', value: 'no-store' }],
        ...(cookies.length ? { 'set-cookie': cookies } : {}),
      },
    };
  }

  function page(status, title, body, cookies = []) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} - ${escape(config.siteName)}</title><style>
:root{color-scheme:light dark;--accent:${config.primary}}body{margin:0;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText;display:grid;place-items:center;min-height:100vh}
main{max-width:30rem;padding:2rem 16px}h1{font-size:1.5rem;margin:0 0 1rem}a.button{display:inline-block;margin:.5rem .5rem 0 0;padding:.5rem 1.25rem;border-radius:999px;background:var(--accent);color:#fff;text-decoration:none}
a.button.secondary{background:transparent;color:inherit;outline:1px solid currentColor}
</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`;
    return {
      status: String(status),
      statusDescription: status === 403 ? 'Forbidden' : 'OK',
      headers: {
        'content-type': [{ key: 'Content-Type', value: 'text/html; charset=utf-8' }],
        'cache-control': [{ key: 'Cache-Control', value: 'no-store' }],
        ...(cookies.length ? { 'set-cookie': cookies } : {}),
      },
      body: html,
    };
  }

  function waitingPage(claims, cookies) {
    return page(403, 'Waiting for approval', `
<p>Your account${claims.email ? ` (${escape(claims.email)})` : ''} needs an admin's approval before you can use ${escape(config.siteName)}.
The admins have been sent your request, and you'll get an email when one of them decides.</p>
<p><a class="button" href="/">Check again</a><a class="button secondary" href="/auth/signout">Sign out</a></p>`, cookies);
  }

  function signIn(request) {
    const state = crypto.randomBytes(24).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const returnTo = request.uri + (request.querystring ? `?${request.querystring}` : '');
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: config.clientId,
      redirect_uri: callbackUrl,
      scope: 'openid email profile',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const saved = Buffer.from(JSON.stringify({ state, verifier, returnTo })).toString('base64url');
    return redirect(`https://${config.cognitoDomain}/oauth2/authorize?${query}`, [cookie(STATE_COOKIE, saved, 600, '/auth/')]);
  }

  async function callback(request, cookies) {
    const query = new URLSearchParams(request.querystring);
    let saved = null;
    try {
      saved = JSON.parse(Buffer.from(cookies[STATE_COOKIE] ?? '', 'base64url').toString());
    } catch { /* missing or altered: start again */ }
    const clearState = cookie(STATE_COOKIE, '', 0, '/auth/');
    if (!saved || !query.get('code') || query.get('state') !== saved.state) {
      return page(200, 'Sign-in did not finish', '<p>The sign-in page sent back an answer this site cannot use; it may have expired.</p><p><a class="button" href="/">Sign in again</a></p>', [clearState]);
    }
    const tokens = await tokenRequest({ grant_type: 'authorization_code', code: query.get('code'), redirect_uri: callbackUrl, code_verifier: saved.verifier });
    const claims = tokens && await verify(tokens.id_token);
    const user = tokens && username(tokens.access_token);
    if (!claims || !user) {
      return page(200, 'Sign-in did not finish', '<p>Cognito did not confirm the sign-in.</p><p><a class="button" href="/">Sign in again</a></p>', [clearState]);
    }
    const returnTo = typeof saved.returnTo === 'string' && saved.returnTo.startsWith('/') && !saved.returnTo.startsWith('//') && !saved.returnTo.startsWith('/auth/') ? saved.returnTo : '/';
    return redirect(returnTo, [clearState, ...sessionCookies(tokens, user)]);
  }

  async function signOut(cookies) {
    const user = cookies[`${prefix}.LastAuthUser`];
    // Revoking the refresh token ends the session's tokens too; a failure only leaves them to expire.
    const refreshToken = user && cookies[`${prefix}.${user}.refreshToken`];
    if (refreshToken) {
      await fetchImpl(`https://${config.cognitoDomain}/oauth2/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken, client_id: config.clientId }).toString(),
      }).catch((error) => console.warn('could not revoke the session', error));
    }
    const query = new URLSearchParams({ client_id: config.clientId, logout_uri: `${origin}/` });
    return redirect(`https://${config.cognitoDomain}/logout?${query}`, clearedCookies(user));
  }

  return async function handle(request) {
    const cookies = parseCookies(request.headers.cookie);
    if (request.uri === '/auth/callback') return callback(request, cookies);
    if (request.uri === '/auth/signout') return signOut(cookies);

    const user = cookies[`${prefix}.LastAuthUser`];
    const claims = user ? await verify(cookies[`${prefix}.${user}.idToken`]) : null;
    if (claims && fresh(claims) && allowed(claims)) return request;

    // An expired token, or one from before an approval: a refresh gives a new ID token with the
    // user's groups as they are now.
    const refreshToken = user && cookies[`${prefix}.${user}.refreshToken`];
    const tokens = refreshToken ? await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }) : null;
    const refreshed = tokens && await verify(tokens.id_token);
    if (refreshed && fresh(refreshed)) {
      const set = sessionCookies({ ...tokens, refresh_token: tokens.refresh_token ?? refreshToken }, user);
      if (allowed(refreshed)) return redirect(request.uri + (request.querystring ? `?${request.querystring}` : ''), set);
      return waitingPage(refreshed, set);
    }
    // Signed in but not approved, and the refresh failed: still waiting (not back to sign-in, which would loop).
    if (claims && fresh(claims)) return waitingPage(claims, []);

    // Signed out: a page load goes to the sign-in page; anything else (a script, an image) is refused.
    const navigation = (header(request, 'sec-fetch-mode') ?? 'navigate') === 'navigate' && request.method === 'GET';
    if (navigation) return signIn(request);
    return { status: '401', statusDescription: 'Unauthorized', headers: { 'cache-control': [{ key: 'Cache-Control', value: 'no-store' }] } };
  };
}

function header(request, name) {
  return request.headers[name]?.[0]?.value;
}

function parseCookies(headers = []) {
  const cookies = {};
  for (const { value } of headers) {
    for (const part of value.split(';')) {
      const at = part.indexOf('=');
      if (at < 0) continue;
      const name = part.slice(0, at).trim();
      if (name in cookies) continue;
      try {
        cookies[name] = decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        cookies[name] = part.slice(at + 1).trim();
      }
    }
  }
  return cookies;
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// The pool's and client's IDs exist only once the stack is deployed, so the stack keeps them in an
// SSM parameter (in its own region), which each new instance of this function reads once.
async function loadGate() {
  const base = require('./config.json');
  const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
  const { Parameter } = await new SSMClient({ region: base.region }).send(new GetParameterCommand({ Name: base.parameter }));
  return createGate({ ...base, ...JSON.parse(Parameter.Value) });
}

let gate;
exports.handler = async (event) => {
  const request = event.Records[0].cf.request;
  try {
    gate ??= loadGate();
    return await (await gate)(request);
  } catch (error) {
    gate = undefined;
    console.error('gate failed', error);
    return { status: '503', statusDescription: 'Service Unavailable', headers: { 'cache-control': [{ key: 'Cache-Control', value: 'no-store' }] } };
  }
};
exports.createGate = createGate;
exports.parseCookies = parseCookies;
