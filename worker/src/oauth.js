// OAuth connectors (kind "oauth"): the user approves once on the provider's page.
// Public PKCE client (S256), no client secret. One exception: a connector whose oauth block names an "app" (github, ADR 0160) is a
// registered app, and its id and secret are the Worker's <app>_CLIENT_ID and <app>_CLIENT_SECRET. Everything provider-specific is in the
// connector's own JSON file (its "oauth" and "mcp" blocks); this module has no per-connector code.
//
//   POST /connect/<name>/start      form t=<fa1 token, scope manage>, return=<https URL on *.flisk.si>
//   GET  /oauth/<name>/callback     provider returns ?code&state; tokens are stored sealed; 303 to return
//   GET  /oauth/<name>-client.json  the public client metadata document (client_id is its own URL)

import { bytesToB64url, encodeUtf8 } from './base64url.js';
import { limitClaims, mayConnect, policyOf } from './app-policy.js';
import { AppTokenError, timingSafeEqual, verifyAppToken } from './app-token.js';
import { NO_STORE, appSecrets, json } from './http.js';
import { withDeadline } from './upstream.js';
import { loadGrant, markNeedsReconnect, openAt, saveGrant, saveRefreshedGrant, sealAt, claimRefresh } from './vault.js';

export const PENDING_SECONDS = 600;
export const REFRESH_MARGIN_SECONDS = 60;
export const cookieName = (name) => `__Host-cx_${name}`;
export const pendingInfo = (name) => `pending:${name}`;

// Raised when a connector has no usable grant. reason: "not_connected" | "needs_reconnect".
export class ConnectionError extends Error {
  constructor(reason) {
    super(`connection refused: ${reason}`);
    this.name = 'ConnectionError';
    this.reason = reason;
  }
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

// RFC 7636: a 43-character verifier from 32 random bytes; the challenge is its SHA-256, base64url.
export async function pkce() {
  const verifier = bytesToB64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = bytesToB64url(await sha256(encodeUtf8(verifier)));
  return { verifier, challenge };
}

/** The client this service is at the provider: {id}, with a secret for a registered app. Null while that app is not set up here. */
export function appClient(desc, env) {
  const app = desc.oauth.app;
  if (!app) return { id: desc.oauth.client };
  const id = env?.[`${app}_CLIENT_ID`];
  const secret = env?.[`${app}_CLIENT_SECRET`];
  return typeof id === 'string' && id && typeof secret === 'string' && secret ? { id, secret } : null;
}

// The OAuth client metadata document (its client_id IS its own URL). Public data only.
export function clientDocument(desc) {
  return {
    client_id: desc.oauth.client,
    client_name: 'Flisk Connectors',
    client_uri: 'https://connectors.flisk.si',
    redirect_uris: [desc.oauth.redirect],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: desc.oauth.scope,
  };
}

export function authorizeUrl(desc, { state, challenge, env }) {
  const u = new URL(desc.oauth.authorize);
  u.searchParams.set('client_id', appClient(desc, env).id);
  u.searchParams.set('redirect_uri', desc.oauth.redirect);
  u.searchParams.set('response_type', 'code');
  // A GitHub App has rights, not scopes: they are set where the app is registered.
  if (!desc.oauth.app) u.searchParams.set('scope', desc.oauth.scope);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  if (desc.oauth.resource) u.searchParams.set('resource', desc.oauth.resource);
  return u.href;
}

// The return URL must be https on flisk.si or one of its subdomains, with no credentials.
export function safeReturnUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const hostOk = u.hostname === 'flisk.si' || u.hostname.endsWith('.flisk.si');
  if (u.protocol !== 'https:' || !hostOk || u.username || u.password) return null;
  return u.href;
}

// Bounded like the adapters' upstream calls: a token endpoint that never answers must not hang the request. Past it the caller gets a 504 and the stored grant is left as it was.
export const TOKEN_TIMEOUT_MS = 5000;

// Token endpoint call. Only the PKCE verifier (or the refresh token) is sent, and the secret of a registered app.
// A token endpoint that does not answer within timeoutMs throws a 504 (the caller leaves the grant unchanged); any other
// failure is null, as before.
async function tokenCall(desc, fetchImpl, body, { timeoutMs = TOKEN_TIMEOUT_MS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = () => Object.assign(new Error('token endpoint did not answer in time'), { status: 504 });
  // Workers fetch has no redirect:'error'; 'manual' leaves a redirect as a non-ok answer.
  let r;
  try {
    r = await withDeadline(signal, fetchImpl(desc.oauth.token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body,
      redirect: 'manual',
      signal,
    }));
  } catch {
    if (signal.aborted) throw timedOut();
    return null;
  }
  if (!r.ok) return null;
  let t;
  try {
    t = await withDeadline(signal, r.json());
  } catch {
    if (signal.aborted) throw timedOut();
    return null;
  }
  if (typeof t?.access_token !== 'string' || !t.access_token) return null;
  return {
    access_token: t.access_token,
    refresh_token: typeof t.refresh_token === 'string' ? t.refresh_token : '',
    // Absent expires_in means the provider issues a non-expiring token (GitHub OAuth apps): null, not a default.
    expires_in: Number.isSafeInteger(t.expires_in) && t.expires_in > 0 ? t.expires_in : null,
  };
}

// The stored expiry: an epoch-seconds number when the provider said how long the token lives, else null.
const expiryOf = (now, tokens) => (tokens.expires_in == null ? null : now + tokens.expires_in);

export function exchangeCode(desc, { fetchImpl, code, verifier, timeoutMs, env }) {
  const client = appClient(desc, env);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: desc.oauth.redirect,
    client_id: client.id,
    code_verifier: verifier,
  });
  if (client.secret) body.set('client_secret', client.secret);
  if (desc.oauth.resource) body.set('resource', desc.oauth.resource);
  return tokenCall(desc, fetchImpl, body, { timeoutMs });
}

// The access token of a grant that is about to end: the stored one, or a new one when that has run out. Nothing is saved.
export async function freshAccess(desc, env, deps, grant) {
  if (typeof grant.expires !== 'number' || grant.expires - deps.now() > REFRESH_MARGIN_SECONDS) return grant.access;
  return grant.refresh ? ((await refreshCall(desc, deps.fetch, grant.refresh, env))?.access_token ?? null) : null;
}

async function refreshCall(desc, fetchImpl, refresh, env) {
  const client = appClient(desc, env);
  if (!client) return null;
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: client.id });
  if (client.secret) body.set('client_secret', client.secret);
  if (desc.oauth.resource) body.set('resource', desc.oauth.resource);
  return tokenCall(desc, fetchImpl, body);
}

// The form every connect start posts (fields t and return): a manage token of a signed-in person, and a safe return URL.
// It must be posted by a page of the app that signed the token (ADR 0123).
// Returns { claims, ret } or { response } with the refusal. Shared by the OAuth and the login-brokered connect.
export async function connectStartForm(req, ctx, connector) {
  const { env, deps } = ctx;
  const form = await req.formData().catch(() => null);
  if (!form) return { response: json(400, { error: 'form' }) };
  let claims;
  try {
    claims = await verifyAppToken(String(form.get('t') || ''), { secrets: appSecrets(env), now: deps.now() });
  } catch (err) {
    if (err instanceof AppTokenError) return { response: json(401, { error: 'unauthorized', reason: err.reason }) };
    throw err;
  }
  if (claims.anon) return { response: json(403, { error: 'sign in' }) };
  if (req.headers.get('Origin') !== policyOf(deps, claims.app).origin) return { response: json(403, { error: 'origin' }) };
  if (!limitClaims(deps, claims).scopes.includes('manage')) return { response: json(403, { error: 'scope' }) };
  if (!mayConnect(deps, claims.app, connector)) return { response: json(403, { error: 'app_not_allowed' }) };
  const ret = safeReturnUrl(form.get('return'));
  if (!ret) return { response: json(400, { error: 'return' }) };
  return { claims, ret };
}

// A connector whose platformEnv names a <X>_ENABLED flag is off until that flag is exactly 'true' (the rule its
// adapter applies to its calls). The connect flow is gated the same way, so no grant can be made while it is off.
export function enabledFlagOff(desc, env) {
  return (Array.isArray(desc.platformEnv) ? desc.platformEnv : []).some(
    (name) => /_ENABLED$/.test(name) && env?.[name] !== 'true',
  );
}

// POST /connect/<name>/start (form fields t and return). Top-level navigation: answers a page that moves on to the provider.
// It is not a 302 on purpose: a browser holds a form's redirects to the `form-action` of the page with the form, which names
// only this service, so a redirect to the provider is stopped and the person is left on a blank page.
export async function startConnect(req, ctx, desc) {
  const { env, deps } = ctx;
  if (enabledFlagOff(desc, env) || !appClient(desc, env)) {
    return json(503, { error: 'unavailable', message: `${desc.name} is not enabled yet` });
  }
  const started = await connectStartForm(req, ctx, desc.name);
  if (started.response) return started.response;
  const { claims, ret } = started;

  const now = deps.now();
  const { verifier, challenge } = await pkce();
  const state = bytesToB64url(crypto.getRandomValues(new Uint8Array(24)));
  const sealed = await sealAt(env, pendingInfo(desc.name), {
    state,
    verifier,
    login: claims.login,
    ret,
    e: now + PENDING_SECONDS,
  });
  const url = authorizeUrl(desc, { state, challenge, env });
  // `location` stays for a caller that is not a browser: a browser ignores it on a 200.
  const headers = new Headers({
    location: url,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': NO_STORE,
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  });
  headers.append(
    'set-cookie',
    `${cookieName(desc.name)}=${sealed}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${PENDING_SECONDS}`,
  );
  const to = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const page = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><title>Connecting</title><script src="https://flisk.si/assets/bar.js" defer></script><script src="https://flisk.si/assets/footer.js" defer></script><p><a href="${to}">Continue</a></p>`;
  return new Response(page, { status: 200, headers });
}

export function cookieValue(req, name) {
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// GET /oauth/<name>/callback: check the state against the sealed cookie, swap the code (PKCE, no secret),
// store the grant under the login that started the connect, then 303 to the return URL.
export async function callback(req, ctx, desc) {
  const { env, deps, db } = ctx;
  if (enabledFlagOff(desc, env) || !appClient(desc, env)) return json(503, { error: 'unavailable', message: `${desc.name} is not enabled yet` });
  const url = new URL(req.url);
  const cookie = cookieValue(req, cookieName(desc.name));
  const pending = cookie ? await openAt(env, pendingInfo(desc.name), cookie) : null;
  const clearCookie = `${cookieName(desc.name)}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
  if (!pending || !(pending.e > deps.now()) || typeof pending.state !== 'string') {
    return json(400, { error: 'state' });
  }
  const givenState = url.searchParams.get('state') || '';
  if (!timingSafeEqual(encodeUtf8(givenState), encodeUtf8(pending.state))) return json(400, { error: 'state' });

  // Single-use: the first callback that claims the state wins. INSERT OR IGNORE changes no row when the state was already
  // used (or a concurrent callback got there first), so a repeat is refused before the code is exchanged (connect_states,
  // as login-connect.js does). Expired claims are pruned first; a repeat still clears the cookie.
  const now = deps.now();
  await db.prepare('DELETE FROM connect_states WHERE expires <= ?').bind(now).run();
  const claimed = await db.prepare('INSERT OR IGNORE INTO connect_states (state, expires) VALUES (?, ?)').bind(pending.state, pending.e).run();
  const changed = claimed?.meta?.changes ?? claimed?.changes ?? 0;
  if (changed !== 1) {
    const repeat = json(400, { error: 'state' });
    repeat.headers.append('set-cookie', clearCookie);
    return repeat;
  }

  const back = new URL(pending.ret);
  const headers = new Headers({ 'cache-control': NO_STORE });
  headers.append('set-cookie', clearCookie);

  if (url.searchParams.get('error')) {
    back.searchParams.set('connect_error', desc.name);
    headers.set('location', back.href);
    return new Response(null, { status: 303, headers });
  }
  const code = url.searchParams.get('code');
  if (!code) return json(400, { error: 'code' });

  let tokens;
  try {
    tokens = await exchangeCode(desc, { fetchImpl: deps.fetch, code, verifier: pending.verifier, env });
  } catch (err) {
    if (err && err.status === 504) return json(504, { error: 'timeout', message: 'token endpoint did not answer in time' });
    throw err;
  }
  if (!tokens) return json(502, { error: 'token_exchange' });
  // An app of our own must give keys that end by themselves (ADR 0160): a setting at GitHub that nothing else would notice when it is off.
  if (desc.oauth.app && !(tokens.expires_in && tokens.refresh_token)) return json(502, { error: 'token_never_ends', message: `the ${desc.name} app gives keys that never end, so nothing was saved` });
  await saveGrant(
    db,
    env,
    pending.login,
    desc.name,
    { access: tokens.access_token, refresh: tokens.refresh_token, expires: expiryOf(now, tokens) },
    now,
  );
  // Some connections end by themselves (ADR 0160). Renewing a key does not move that day, connecting again does.
  if (desc.oauth.maxDays) await db.prepare('UPDATE grants SET ends_at = ? WHERE login = ? AND connector = ?').bind(now + desc.oauth.maxDays * 86400, pending.login, desc.name).run();
  back.searchParams.set('connected', desc.name);
  headers.set('location', back.href);
  return new Response(null, { status: 303, headers });
}

// The token to use now, with the refresh_version it was read at. Refreshes when it expires within the margin
// (or when force is set). `rejected` is the {access, version} an upstream just refused: the retry after a 401.
export async function readToken(ctx, desc, login, { force = false, rejected = null } = {}) {
  const { db, env, deps } = ctx;
  const loaded = await loadGrant(db, env, login, desc.name, ctx.githubId, ctx.app);
  if (!loaded || !loaded.grant) throw new ConnectionError('not_connected');
  if (loaded.row.status === 'needs_reconnect') throw new ConnectionError('needs_reconnect');
  const now = deps.now();
  if (typeof loaded.row.ends_at === 'number' && loaded.row.ends_at <= now) throw new ConnectionError('needs_reconnect');
  const version = loaded.row.refresh_version;
  const held = { access: loaded.grant.access, version };

  let needRefresh;
  if (rejected) {
    // Another request saved a newer token after the refused one was read: use that one.
    if (held.access !== rejected.access) return held;
    // The refused token is still stored, but its refresh is already claimed (not saved yet): wait for the save.
    if (version !== rejected.version) return awaitNewerToken(db, env, login, desc, held.access);
    // Nobody refreshed since the refused token was read: this request refreshes it, at that version.
    needRefresh = true;
  } else {
    // Refresh only when there is something to refresh with and a known expiry is near. A grant with no
    // expiry (null) or no refresh token keeps its access token: the provider decides whether it still works.
    const expiresSoon = typeof loaded.grant.expires === 'number' && loaded.grant.expires - now <= REFRESH_MARGIN_SECONDS;
    needRefresh = force || (expiresSoon && !!loaded.grant.refresh);
    if (!needRefresh) return held;
  }

  // Compare-and-swap at the version this token was read with: only one request refreshes a given refresh token.
  const won = await claimRefresh(db, login, desc.name, version);
  if (!won) return awaitNewerToken(db, env, login, desc, held.access);
  const claimed = version + 1;
  if (!loaded.grant.refresh) {
    await markNeedsReconnect(db, login, desc.name, 'no refresh token', now, claimed);
    throw new ConnectionError('needs_reconnect');
  }
  const tokens = await refreshCall(desc, deps.fetch, loaded.grant.refresh, env);
  if (!tokens) {
    await markNeedsReconnect(db, login, desc.name, 'refresh failed', now, claimed);
    throw new ConnectionError('needs_reconnect');
  }
  // Conditional write: a revoke (or a reconnect) that landed during the refresh wins, and the connection stays as it is.
  const stored = await saveRefreshedGrant(
    db,
    env,
    login,
    desc.name,
    {
      access: tokens.access_token,
      refresh: tokens.refresh_token || loaded.grant.refresh,
      expires: expiryOf(now, tokens),
    },
    now,
    version,
  );
  if (!stored) throw new ConnectionError('not_connected');
  return { access: tokens.access_token, version: claimed };
}

export async function accessToken(ctx, desc, login, opts = {}) {
  return (await readToken(ctx, desc, login, opts)).access;
}

const TOKEN_WAIT_MS = 10_000;
const TOKEN_POLL_MS = 50;

// A loser of the compare-and-swap (or a retry behind an in-flight refresh) waits for the winner to save the new
// grant, then uses it. The winner's failure shows as needs_reconnect and is thrown.
async function awaitNewerToken(db, env, login, desc, staleAccess) {
  const deadline = Date.now() + TOKEN_WAIT_MS;
  for (;;) {
    const again = await loadGrant(db, env, login, desc.name);
    if (!again || !again.grant) throw new ConnectionError('not_connected');
    if (again.row.status === 'needs_reconnect') throw new ConnectionError('needs_reconnect');
    if (again.grant.access !== staleAccess) return { access: again.grant.access, version: again.row.refresh_version };
    if (Date.now() >= deadline) throw new ConnectionError('needs_reconnect');
    await new Promise((resolve) => setTimeout(resolve, TOKEN_POLL_MS));
  }
}
