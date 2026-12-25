// gel:no-site-chrome a consent screen runs no scripts
// Outside agents sign in here (ADR 0128): OAuth 2.1, authorization code + PKCE S256, public clients.
//
//   GET  /.well-known/oauth-protected-resource[/mcp]   what /mcp is and who signs people in
//   GET  /.well-known/oauth-authorization-server       the endpoints below
//   POST /agent/register   dynamic client registration; stores nothing: the client_id is the sealed request
//   GET  /agent/authorize  checks the request, sends the person to login.flisk.si
//   POST /agent/return     login's form post (flisk_token): who the person is, then the consent page (agents-consent.js)
//   POST /agent/token      code -> access token (1 hour, /mcp only) + refresh token (90 days, new on every use)
//   POST /agent/revoke     ends the connection a token belongs to (RFC 7009): `flisk logout` (ADR 0153)
//
// Everything here is off unless env.AGENTS_ENABLED is exactly "1". Tokens and codes are random; only their SHA-256 is stored.
// A refresh token used again after the 60-second grace ends the whole connection. A used code used again does too.

import { b64urlToBytes, bytesToB64url, encodeUtf8 } from './base64url.js';
import { timingSafeEqual } from './app-token.js';
import { FLISK_SANS_CSP, FLISK_SANS_LINK, NO_STORE, json } from './http.js';
import { FLISK_AI, createAiKey, revokeEndedAiKeys } from './agents-ai.js';
import { cookieValue } from './oauth.js';
import { openAt, sealAt } from './vault.js';

export const agentsOn = (env) => !!env && env.AGENTS_ENABLED === '1';

export const ACCESS_SECONDS = 3600;
export const REFRESH_SECONDS = 90 * 86400;
export const GRACE_SECONDS = 60;
export const CODE_SECONDS = 600;
export const STATE_SECONDS = 600;
export const LOGIN_ORIGIN_DEFAULT = 'https://login.flisk.si';
export const AGENT_SCOPES = Object.freeze(['read', 'write', 'spend']);

export const issuerOf = (req, env) => (env && env.PUBLIC_ORIGIN) || new URL(req.url).origin;

// The only places a code may be sent, and the name the person sees for each. The name the app gives itself is never shown.
const CALLBACKS = Object.freeze({
  'https://claude.ai/api/mcp/auth_callback': 'Claude',
  'https://claude.com/api/mcp/auth_callback': 'Claude',
});

/** The name for this redirect address, or null when codes may not go there. */
export function clientNameFor(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hash || u.username || u.password) return null;
  if (u.protocol === 'https:' && !u.port && Object.hasOwn(CALLBACKS, u.origin + u.pathname) && !u.search) return CALLBACKS[u.origin + u.pathname];
  // An app on the person's own computer. Not "localhost.evil.com": the host must be exactly one of these.
  if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return OWN_COMPUTER;
  return null;
}

/** The name shown for any app on the person's own computer. The page cannot tell which app it is (ADR 0131). */
export const OWN_COMPUTER = 'An app on your computer';

/**
 * The code an app on the person's computer shows next to the one on the consent page (ADR 0153), like "WDJB-MJHT". Both sides
 * calculate it from the PKCE challenge, so nothing is stored. It is not a secret and proves nothing to the server: it lets the
 * person see that this page belongs to their terminal. flisk-cli has the same function; changing one means changing both.
 */
export async function matchCode(challenge) {
  const letters = 'BCDFGHJKLMNPQRSTVWXZ';
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encodeUtf8(`flisk-code:${challenge}`)));
  const code = Array.from(hash.slice(0, 8), (b) => letters[b % letters.length]).join('');
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

const clientInfo = (kind) => `agent-client:${kind}`;
const stateInfo = 'agent-state';

// SameSite=None: login's form post back is cross-site, and a Lax cookie would not come with it.
const cookie = (name, value, age) => `__Host-${name}=${value}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=${age}`;

const oauthError = (status, error, description) => json(status, { error, error_description: description });

export const sha256b64 = async (text) => bytesToB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encodeUtf8(text))));
const randomToken = (prefix) => `${prefix}_${bytesToB64url(crypto.getRandomValues(new Uint8Array(32)))}`;
const changesOf = (res) => (res && res.meta ? res.meta.changes : (res && res.changes) || 0);

export function discovery(req, env) {
  const origin = issuerOf(req, env);
  const { pathname } = new URL(req.url);
  if (pathname === '/.well-known/oauth-authorization-server') {
    return json(200, {
      issuer: origin,
      authorization_endpoint: `${origin}/agent/authorize`,
      token_endpoint: `${origin}/agent/token`,
      registration_endpoint: `${origin}/agent/register`,
      revocation_endpoint: `${origin}/agent/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
    });
  }
  return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ['header'] });
}

// POST /agent/register. The client_id is the request, sealed: nothing is stored, so strangers cannot fill the database.
export async function register(req, ctx) {
  let body;
  try {
    const text = await req.text();
    if (text.length > 8192) return oauthError(413, 'invalid_client_metadata', 'too large');
    body = JSON.parse(text);
  } catch {
    return oauthError(400, 'invalid_client_metadata', 'not JSON');
  }
  const uris = body && Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (uris.length === 0 || uris.length > 5 || !uris.every((u) => typeof u === 'string' && clientNameFor(u))) {
    return oauthError(400, 'invalid_redirect_uri', 'this redirect address is not allowed');
  }
  const clientId = await sealAt(ctx.env, clientInfo('v1'), { uris });
  return json(201, {
    client_id: clientId,
    redirect_uris: uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  });
}

export async function openClientFor(env, clientId, redirectUri) {
  const client = typeof clientId === 'string' ? await openAt(env, clientInfo('v1'), clientId) : null;
  if (!client || !Array.isArray(client.uris) || typeof redirectUri !== 'string') return null;
  // Exact match, as OAuth 2.1 says; a localhost app may use another port, so it must have registered that one.
  if (!client.uris.includes(redirectUri) || !clientNameFor(redirectUri)) return null;
  return { name: clientNameFor(redirectUri) };
}

const page = (status, title, text) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>${FLISK_SANS_LINK}<body style="font:400 16px 'Flisk Sans',system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-weight:450;letter-spacing:-.016em">${title}</h1><p>${text}</p>`, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': NO_STORE, 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', 'content-security-policy': `default-src 'none'; ${FLISK_SANS_CSP}; base-uri 'none'; frame-ancestors 'none'` },
  });

const redirectWith = (uri, params, extra = {}) => {
  const to = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) to.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { location: to.href, 'cache-control': NO_STORE, ...extra } });
};

// GET /agent/authorize
export async function authorize(req, ctx) {
  const { env, deps } = ctx;
  const q = new URL(req.url).searchParams;
  const client = await openClientFor(env, q.get('client_id'), q.get('redirect_uri'));
  // Without a known client and address nothing is sent anywhere: the person sees the error here.
  if (!client) return page(400, 'Cannot connect', 'This agent is not known to Flisk, or its return address is not allowed.');
  const redirect = q.get('redirect_uri');
  const state = q.get('state') || undefined;
  const fail = (error, description) => redirectWith(redirect, { error, error_description: description, state });
  if (q.get('response_type') !== 'code') return fail('unsupported_response_type', 'only code');
  const challenge = q.get('code_challenge') || '';
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail('invalid_request', 'PKCE S256 is required');
  const resource = q.get('resource');
  if (resource && resource !== `${issuerOf(req, env)}/mcp`) return fail('invalid_target', 'this server only signs in for /mcp');
  // Optional: the app names the connectors it wants, and the page then lists only those (ADR 0153). Nothing is ticked by it.
  const asked = q.get('connectors');
  const only = asked === null ? null : asked.split(',');
  if (only && (only.length > 20 || !only.every((n) => /^[a-z0-9-]{1,64}$/.test(n)))) return fail('invalid_request', 'connectors is a list of names');
  const sealed = await sealAt(env, stateInfo, { client_id: q.get('client_id'), redirect, state: state ?? null, challenge, only, e: deps.now() + STATE_SECONDS });
  const to = new URL('/start', env.LOGIN_ORIGIN || LOGIN_ORIGIN_DEFAULT);
  to.searchParams.set('return', `${issuerOf(req, env)}/agent/return`);
  to.searchParams.set('post', '1');
  return new Response(null, {
    status: 302,
    headers: { location: to.href, 'cache-control': NO_STORE, 'set-cookie': cookie('agent_state', sealed, STATE_SECONDS) },
  });
}

// The login token, checked with login's public key (cached by the platform for 5 minutes). { login, id } or null.
export async function whoSignedIn(ctx, token, audience) {
  const { env, deps } = ctx;
  try {
    const key = (await (await deps.fetch(`${env.LOGIN_ORIGIN || LOGIN_ORIGIN_DEFAULT}/key`, { cf: { cacheTtl: 300 } })).text()).trim();
    const [payload, sig] = String(token).split('.');
    if (!key || !payload || !sig) return null;
    const pub = await crypto.subtle.importKey('raw', b64urlToBytes(key), 'Ed25519', false, ['verify']);
    if (!(await crypto.subtle.verify('Ed25519', pub, b64urlToBytes(sig), encodeUtf8(payload)))) return null;
    const p = JSON.parse(new TextDecoder().decode(b64urlToBytes(payload)));
    if (p.aud !== audience || !(p.exp > deps.now()) || typeof p.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(p.login) || !Number.isSafeInteger(p.id)) return null;
    return { login: p.login, id: p.id };
  } catch {
    return null;
  }
}

/** The pending request kept in the sealed cookie, or null. */
export async function pendingRequest(req, ctx) {
  const raw = cookieValue(req, '__Host-agent_state');
  const pending = raw ? await openAt(ctx.env, stateInfo, raw) : null;
  return pending && pending.e > ctx.deps.now() ? pending : null;
}

// POST /agent/return: login's form post. Who the person is, then the consent page (ADR 0128: ours, not login's).
export async function loginReturn(req, ctx, consent) {
  const pending = await pendingRequest(req, ctx);
  if (!pending) return page(400, 'Cannot connect', 'This sign-in took too long or was not started here. Start again from the agent.');
  const form = await req.formData().catch(() => null);
  const who = await whoSignedIn(ctx, String(form?.get('flisk_token') || ''), issuerOf(req, ctx.env));
  if (!who) return page(400, 'Cannot connect', 'Flisk could not tell who you are. Start again from the agent.');
  const client = await openClientFor(ctx.env, pending.client_id, pending.redirect);
  if (!client) return page(400, 'Cannot connect', 'This agent is not known to Flisk.');
  await dropOtherPeople(ctx, who);
  return consent(req, ctx, { who, client, pending });
}

/**
 * GitHub lets a freed name be taken by someone else (ADR 0126). A connection stores the GitHub id next to the login; when that
 * login signs in with another id, it is another person, and the agent connections kept for the old one are deleted.
 */
export async function dropOtherPeople(ctx, who) {
  const { results } = await ctx.db.prepare('SELECT id FROM agent_connections WHERE login = ? AND github_id != ? AND revoked_at IS NULL').bind(who.login, who.id).all();
  for (const row of results || []) await endConnection(ctx, row.id, ctx.deps.now());
}

/** Issues a code for what the person ticked (called by the consent page). Returns the redirect to the agent. */
export async function issueCode(ctx, { who, pending, client, connectors }) {
  const { db, deps } = ctx;
  const code = randomToken('fac');
  const data = JSON.stringify({ login: who.login, id: who.id, client_id: pending.client_id, redirect: pending.redirect, challenge: pending.challenge, client_name: client.name, connectors });
  await db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires, used_at, data) VALUES (?, 'code', NULL, ?, NULL, ?)")
    .bind(await sha256b64(code), deps.now() + CODE_SECONDS, data).run();
  return redirectWith(pending.redirect, { code, state: pending.state ?? undefined }, { 'set-cookie': cookie('agent_state', '', 0) });
}

async function mint(db, now, connId, extra = {}) {
  const access = randomToken('fat');
  const refresh = randomToken('frt');
  await db.batch([
    db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires, used_at, data) VALUES (?, 'access', ?, ?, NULL, NULL)").bind(await sha256b64(access), connId, now + ACCESS_SECONDS),
    db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires, used_at, data) VALUES (?, 'refresh', ?, ?, NULL, NULL)").bind(await sha256b64(refresh), connId, now + REFRESH_SECONDS),
  ]);
  return json(200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, ...extra });
}

/** Ends one connection: its tokens stop working at once, and its Flisk AI key (ADR 0157) is revoked. */
export async function endConnection(ctx, connId, now) {
  const { db } = ctx;
  await db.batch([
    db.prepare('UPDATE agent_connections SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, connId),
    db.prepare('DELETE FROM agent_tokens WHERE conn_id = ?').bind(connId),
  ]);
  await revokeEndedAiKeys(ctx, connId);
}

const verifierOk = async (verifier, challenge) =>
  typeof verifier === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) && timingSafeEqual(encodeUtf8(await sha256b64(verifier)), encodeUtf8(challenge));

// POST /agent/token
export async function token(req, ctx) {
  const { db, deps } = ctx;
  const form = await req.formData().catch(() => null);
  if (!form) return oauthError(400, 'invalid_request', 'form body');
  const get = (k) => String(form.get(k) ?? '');
  const now = deps.now();
  const grant = get('grant_type');

  if (grant === 'authorization_code') {
    const hash = await sha256b64(get('code'));
    const row = await db.prepare("SELECT * FROM agent_tokens WHERE hash = ? AND kind = 'code'").bind(hash).first();
    if (!row) return oauthError(400, 'invalid_grant', 'unknown code');
    if (row.used_at !== null) {
      // A code used twice: someone may have stolen it. End what it made.
      if (row.conn_id) await endConnection(ctx, row.conn_id, now);
      return oauthError(400, 'invalid_grant', 'code already used');
    }
    const claimed = await db.prepare("UPDATE agent_tokens SET used_at = ? WHERE hash = ? AND kind = 'code' AND used_at IS NULL AND expires > ?").bind(now, hash, now).run();
    if (changesOf(claimed) !== 1) return oauthError(400, 'invalid_grant', 'code expired');
    const data = JSON.parse(row.data);
    if (data.client_id !== get('client_id') || data.redirect !== get('redirect_uri')) return oauthError(400, 'invalid_grant', 'wrong client');
    if (!(await verifierOk(get('code_verifier'), data.challenge))) return oauthError(400, 'invalid_grant', 'wrong code_verifier');
    const connId = crypto.randomUUID();
    await db.batch([
      db.prepare('INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created, last_used, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)')
        .bind(connId, data.login, data.id, data.client_name, JSON.stringify(data.connectors), now),
      db.prepare("UPDATE agent_tokens SET conn_id = ? WHERE hash = ? AND kind = 'code'").bind(connId, hash),
    ]);
    // Flisk AI was ticked (ADR 0157): the person's own key for it, in this answer only. No key, no connection.
    let ai = {};
    if (data.connectors.includes(FLISK_AI)) {
      const made = await createAiKey(ctx, { login: data.login, githubId: data.id });
      if (!made.key) {
        await endConnection(ctx, connId, now);
        return oauthError(made.error === 'temporarily_unavailable' ? 503 : 400, made.error, made.description);
      }
      await db.prepare('UPDATE agent_connections SET ai_key_id = ? WHERE id = ?').bind(made.id, connId).run();
      // Ended while the key was being made (the code was used twice, or the person disconnected): that ending found no key to revoke.
      if (await db.prepare('SELECT 1 FROM agent_connections WHERE id = ? AND revoked_at IS NOT NULL').bind(connId).first()) {
        await revokeEndedAiKeys(ctx, connId);
        return oauthError(400, 'invalid_grant', 'the connection has ended');
      }
      ai = { flisk_ai_key: made.key };
    }
    // Who signed in, so that a terminal can say "Signed in as octo".
    return mint(db, now, connId, { login: data.login, ...ai });
  }

  if (grant === 'refresh_token') {
    const hash = await sha256b64(get('refresh_token'));
    const row = await db.prepare("SELECT t.*, c.revoked_at FROM agent_tokens t JOIN agent_connections c ON c.id = t.conn_id WHERE t.hash = ? AND t.kind = 'refresh'").bind(hash).first();
    if (!row || row.revoked_at || row.expires <= now) return oauthError(400, 'invalid_grant', 'unknown or expired refresh token');
    const claimed = await db.prepare("UPDATE agent_tokens SET used_at = ? WHERE hash = ? AND used_at IS NULL").bind(now, hash).run();
    if (changesOf(claimed) !== 1) {
      // Used before. Two requests at once are fine for a minute; later it is a copy, and the connection ends.
      const again = await db.prepare('SELECT used_at FROM agent_tokens WHERE hash = ?').bind(hash).first();
      if (!again || again.used_at === null || now - again.used_at > GRACE_SECONDS) {
        await endConnection(ctx, row.conn_id, now);
        return oauthError(400, 'invalid_grant', 'refresh token already used');
      }
    }
    // Old access tokens of this connection stop with the new pair only when they expire (1 hour at most).
    return mint(db, now, row.conn_id);
  }
  return oauthError(400, 'unsupported_grant_type', 'authorization_code or refresh_token');
}

// POST /agent/revoke (RFC 7009). Either token ends the whole connection. An unknown token is a 200 too: there is nothing left to end.
export async function revoke(req, ctx) {
  const form = await req.formData().catch(() => null);
  const raw = form ? form.get('token') : null;
  if (typeof raw !== 'string' || !raw) return oauthError(400, 'invalid_request', 'token is missing');
  const row = await ctx.db.prepare("SELECT conn_id FROM agent_tokens WHERE hash = ? AND kind IN ('access', 'refresh')").bind(await sha256b64(raw)).first();
  if (row && row.conn_id) await endConnection(ctx, row.conn_id, ctx.deps.now());
  return json(200, {});
}

/** Can an outside agent of this person still use this connector? It has to be ticked, and the agent's sign-in still alive. */
export async function agentUses(ctx, login, connector) {
  if (!agentsOn(ctx.env)) return false;
  const row = await ctx.db
    .prepare(`SELECT 1 AS yes FROM agent_connections c WHERE c.login = ? AND c.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM json_each(c.connectors) WHERE value = ?)
      AND EXISTS (SELECT 1 FROM agent_tokens t WHERE t.conn_id = c.id AND t.kind = 'refresh' AND t.used_at IS NULL AND t.expires > ?)`)
    .bind(login, connector, ctx.deps.now()).first();
  return !!row;
}

/** Claims for /mcp from "Authorization: Bearer fat_...", or null. Only the hash is looked up. */
export async function authenticateAgent(ctx, header) {
  const raw = /^Bearer (fat_[A-Za-z0-9_-]{43})$/.exec(header || '');
  if (!raw) return null;
  const now = ctx.deps.now();
  const row = await ctx.db
    .prepare("SELECT c.* FROM agent_tokens t JOIN agent_connections c ON c.id = t.conn_id WHERE t.hash = ? AND t.kind = 'access' AND t.expires > ? AND c.revoked_at IS NULL")
    .bind(await sha256b64(raw[1]), now).first();
  if (!row) return null;
  // "Last used" is for the person; a write a minute is plenty.
  if (row.last_used === null || now - row.last_used >= 60) await ctx.db.prepare('UPDATE agent_connections SET last_used = ? WHERE id = ?').bind(now, row.id).run();
  return { app: 'agent', login: row.login, githubId: row.github_id, exp: now + ACCESS_SECONDS, scopes: [...AGENT_SCOPES], agent: row.id, connectors: JSON.parse(row.connectors) };
}

export const DEFAULT_DAILY_CALLS = 500;
export const KEEP_DAYS = 30;
const DAY = 86400;

const dailyLimit = (env) => {
  const n = Number(env && env.AGENT_DAILY_CALLS);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAILY_CALLS;
};

/** True when this connection has used its calls for today (the UTC day). Counts the record, so nothing else is stored. */
export async function overDailyLimit(ctx, connId) {
  const now = ctx.deps.now();
  const row = await ctx.db.prepare('SELECT count(*) AS n FROM agent_calls WHERE conn_id = ? AND at >= ?').bind(connId, now - (now % DAY)).first();
  return (row ? row.n : 0) >= dailyLimit(ctx.env);
}

/** One row for a call: time, connection, connector, action, result code. No arguments, no answer. Old rows are swept now and then. */
export async function recordCall(ctx, connId, connector, action, code) {
  const now = ctx.deps.now();
  await ctx.db.prepare('INSERT INTO agent_calls (at, conn_id, connector, action, code) VALUES (?, ?, ?, ?, ?)')
    .bind(now, connId, String(connector).slice(0, 64), String(action).slice(0, 64), code).run();
  if (Math.random() < 0.01) {
    await ctx.db.batch([
      ctx.db.prepare('DELETE FROM agent_calls WHERE at < ?').bind(now - KEEP_DAYS * DAY),
      ctx.db.prepare('DELETE FROM agent_tokens WHERE expires < ? AND kind != ?').bind(now - DAY, 'refresh'),
    ]);
  }
}
