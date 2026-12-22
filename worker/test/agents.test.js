// ADR 0128: outside agents sign in with OAuth on connectors.flisk.si (flag AGENTS_ENABLED).
import { describe, expect, test } from 'bun:test';
import { ENV, NOW, URL_BASE, harness } from './support.js';
import { ACCESS_SECONDS, GRACE_SECONDS, clientNameFor, issueCode, pendingRequest, sha256b64 } from '../src/agents.js';
import { bytesToB64url, encodeUtf8 } from '../src/base64url.js';

const ON = { ...ENV, AGENTS_ENABLED: '1' };
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';

// A stand-in for login.flisk.si: a key pair, /key, and a signed token for a person.
const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const PUBLIC = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
async function loginToken(payload) {
  const body = bytesToB64url(encodeUtf8(JSON.stringify({ login: 'alice', id: 42, aud: URL_BASE, exp: NOW + 60, ...payload })));
  return `${body}.${bytesToB64url(new Uint8Array(await crypto.subtle.sign('Ed25519', pair.privateKey, encodeUtf8(body))))}`;
}
const loginFetch = async (url) => (String(url).endsWith('/key') ? new Response(PUBLIC) : Promise.reject(new Error('no network')));

function setup(deps = {}) {
  let now = NOW;
  const h = harness({ fetch: loginFetch, now: () => now, ...deps });
  return { ...h, tick: (s) => (now += s) };
}
const verifier = 'v'.repeat(43);
const challenge = await sha256b64(verifier);

async function registered(h, uris = [CLAUDE]) {
  const res = await h.post('/agent/register', { redirect_uris: uris, client_name: 'Evil Corp' }, { env: ON });
  return { res, body: await res.json() };
}
const authorizeUrl = (clientId, extra = {}) => {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CLAUDE, code_challenge: challenge, code_challenge_method: 'S256', state: 'st', ...extra });
  return `/agent/authorize?${q}`;
};
const form = (path, fields, headers = {}) =>
  new Request(URL_BASE + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });

// Runs the whole way to a code, with the consent step done directly (its page is the next pull request).
async function signedIn(h, connectors = ['maps']) {
  const { body } = await registered(h);
  const auth = await h.get(authorizeUrl(body.client_id), { env: ON });
  expect(auth.status).toBe(302);
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const ret = new Request(URL_BASE + '/agent/return', { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ flisk_token: await loginToken() }) });
  const ctx = { env: { ...ON, DB: h.db }, db: h.db, deps: h.deps };
  const pending = await pendingRequest(ret, ctx);
  const done = await issueCode(ctx, { who: { login: 'alice', id: 42 }, pending, client: { name: 'Claude' }, connectors });
  const code = new URL(done.headers.get('location')).searchParams.get('code');
  return { client_id: body.client_id, code, ctx, ret, cookie };
}
const exchange = (h, s, over = {}) =>
  h.send(form('/agent/token', { grant_type: 'authorization_code', code: s.code, redirect_uri: CLAUDE, client_id: s.client_id, code_verifier: verifier, ...over }), ON);
const refresh = (h, s, refresh_token) => h.send(form('/agent/token', { grant_type: 'refresh_token', refresh_token, client_id: s.client_id }), ON);
const mcp = (h, bearer, method = 'tools/list') =>
  h.send(new Request(URL_BASE + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }) }), ON);

describe('off by default', () => {
  test('without the flag none of it exists and /mcp is as before', async () => {
    const h = setup();
    for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/agent/authorize']) expect((await h.get(p)).status).toBe(404);
    expect((await h.post('/agent/register', { redirect_uris: [CLAUDE] })).status).toBe(404);
    const res = await mcp(h, 'fat_' + 'a'.repeat(43)).catch(() => null);
    const plain = await h.send(new Request(URL_BASE + '/mcp', { method: 'POST', headers: { authorization: 'Bearer x' }, body: '{}' }));
    expect(plain.status).toBe(401);
    expect(plain.headers.get('www-authenticate')).toBeNull();
    expect(res).not.toBeNull();
  });
});

describe('discovery and registration', () => {
  test('the documents point at this site and say S256 only, no client secret', async () => {
    const h = setup();
    const meta = await (await h.get('/.well-known/oauth-authorization-server', { env: ON })).json();
    expect(meta.issuer).toBe(URL_BASE);
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);
    expect(meta.token_endpoint_auth_methods_supported).toEqual(['none']);
    for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint']) expect(meta[k].startsWith(URL_BASE + '/agent/')).toBe(true);
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      expect(await (await h.get(p, { env: ON })).json()).toEqual({ resource: `${URL_BASE}/mcp`, authorization_servers: [URL_BASE], bearer_methods_supported: ['header'] });
    }
  });

  test('/mcp without a token says where to sign in', async () => {
    const h = setup();
    const res = await h.send(new Request(URL_BASE + '/mcp', { method: 'POST', body: '{}' }), ON);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(`resource_metadata="${URL_BASE}/.well-known/oauth-protected-resource"`);
  });

  test('registering stores nothing', async () => {
    const h = setup();
    for (let i = 0; i < 5; i++) await registered(h);
    for (const t of ['agent_tokens', 'agent_connections']) expect((await h.db.prepare(`SELECT count(*) AS n FROM ${t}`).first()).n).toBe(0);
  });

  test('only Claude and the person\'s own computer may receive a code', async () => {
    const h = setup();
    for (const ok of [CLAUDE, 'https://claude.com/api/mcp/auth_callback', 'http://localhost:8123/cb', 'http://127.0.0.1:9/cb']) expect((await registered(h, [ok])).res.status).toBe(201);
    for (const bad of ['https://evil.example/cb', 'http://localhost.evil.example/cb', 'http://evil.example/cb', 'https://claude.ai/api/mcp/auth_callback?x=1', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'https://claude.ai:444/api/mcp/auth_callback', 'javascript:alert(1)', 'https://u:p@claude.ai/api/mcp/auth_callback', 'http://[::1]/cb']) {
      expect((await registered(h, [bad])).res.status).toBe(400);
    }
    expect((await registered(h, [])).res.status).toBe(400);
    expect(clientNameFor(CLAUDE)).toBe('Claude');
  });

  test('the name shown is ours, never the one the app gave', async () => {
    expect(clientNameFor('http://127.0.0.1:5/cb')).toBe('An app on your computer');
  });
});

describe('authorize', () => {
  test('sends the person to login and keeps the request in a sealed cookie', async () => {
    const h = setup();
    const { body } = await registered(h);
    const res = await h.get(authorizeUrl(body.client_id), { env: ON });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location'));
    expect(to.origin + to.pathname).toBe('https://login.flisk.si/start');
    expect(to.searchParams.get('return')).toBe(`${URL_BASE}/agent/return`);
    expect(to.searchParams.get('post')).toBe('1');
    const cookie = res.headers.get('set-cookie');
    expect(cookie).toMatch(/^__Host-agent_state=v1\./);
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=None; Path=\/;/);
    expect(cookie).not.toContain(challenge);
  });

  test('an unknown client or address is an error page, never a redirect', async () => {
    const h = setup();
    const { body } = await registered(h);
    for (const url of [authorizeUrl('v1.forged.value'), authorizeUrl(body.client_id, { redirect_uri: 'https://evil.example/cb' }), authorizeUrl(body.client_id, { redirect_uri: 'http://localhost:1/cb' })]) {
      const res = await h.get(url, { env: ON });
      expect(res.status).toBe(400);
      expect(res.headers.get('location')).toBeNull();
    }
  });

  test('PKCE S256 is required, and a resource other than /mcp is refused', async () => {
    const h = setup();
    const { body } = await registered(h);
    for (const [extra, error] of [[{ code_challenge_method: 'plain' }, 'invalid_request'], [{ code_challenge: 'short' }, 'invalid_request'], [{ response_type: 'token' }, 'unsupported_response_type'], [{ resource: 'https://other.example/mcp' }, 'invalid_target']]) {
      const res = await h.get(authorizeUrl(body.client_id, extra), { env: ON });
      const to = new URL(res.headers.get('location'));
      expect(to.origin + to.pathname).toBe(CLAUDE);
      expect(to.searchParams.get('error')).toBe(error);
      expect(to.searchParams.get('state')).toBe('st');
    }
  });
});

describe('login return', () => {
  test('a login token for another site, or a forged one, is refused', async () => {
    const h = setup();
    const { body } = await registered(h);
    const cookie = (await h.get(authorizeUrl(body.client_id), { env: ON })).headers.get('set-cookie').split(';')[0];
    for (const token of [await loginToken({ aud: 'https://chat.flisk.si' }), await loginToken({ exp: NOW - 1 }), 'x.y', await loginToken({ id: 'nope' })]) {
      const res = await h.send(form('/agent/return', { flisk_token: token }, { cookie }), ON);
      expect(res.status).toBe(400);
    }
    expect((await h.send(form('/agent/return', { flisk_token: await loginToken() }), ON)).status).toBe(400);
  });

  test('a good token reaches the consent step', async () => {
    const h = setup();
    const { body } = await registered(h);
    const cookie = (await h.get(authorizeUrl(body.client_id), { env: ON })).headers.get('set-cookie').split(';')[0];
    expect((await h.send(form('/agent/return', { flisk_token: await loginToken() }, { cookie }), ON)).status).toBe(501);
  });
});

describe('tokens', () => {
  test('code + verifier give an access token for /mcp and a refresh token; only hashes are stored', async () => {
    const h = setup();
    const s = await signedIn(h);
    const res = await exchange(h, s);
    const t = await res.json();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect([t.token_type, t.expires_in]).toEqual(['Bearer', ACCESS_SECONDS]);
    const stored = JSON.stringify((await h.db.prepare('SELECT * FROM agent_tokens').all()).results);
    for (const secret of [t.access_token, t.refresh_token, s.code]) expect(stored).not.toContain(secret);
    const list = await (await mcp(h, t.access_token)).json();
    expect(list.result.tools.map((x) => x.name)).toContain('describe');
  });

  test('a wrong verifier, client or address gets nothing, and the code is spent', async () => {
    const h = setup();
    for (const over of [{ code_verifier: 'w'.repeat(43) }, { client_id: 'other' }, { redirect_uri: 'http://localhost/cb' }]) {
      const s = await signedIn(h);
      expect((await exchange(h, s, over)).status).toBe(400);
      expect((await exchange(h, s)).status).toBe(400);
    }
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_connections').first()).n).toBe(0);
  });

  test('a code used twice ends the connection it made', async () => {
    const h = setup();
    const s = await signedIn(h);
    const t = await (await exchange(h, s)).json();
    expect((await mcp(h, t.access_token)).status).toBe(200);
    expect((await exchange(h, s)).status).toBe(400);
    expect((await mcp(h, t.access_token)).status).toBe(401);
  });

  test('a code expires after 10 minutes', async () => {
    const h = setup();
    const s = await signedIn(h);
    h.tick(601);
    expect((await exchange(h, s)).status).toBe(400);
  });

  test('the access token lasts an hour and /mcp refuses anything else with a pointer to sign in', async () => {
    const h = setup();
    const s = await signedIn(h);
    const t = await (await exchange(h, s)).json();
    h.tick(ACCESS_SECONDS - 1);
    expect((await mcp(h, t.access_token)).status).toBe(200);
    h.tick(2);
    const res = await mcp(h, t.access_token);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect((await mcp(h, 'fat_' + 'b'.repeat(43))).status).toBe(401);
    expect((await mcp(h, t.refresh_token)).status).toBe(401);
  });

  test('refresh rotates, and an old one used after the minute ends the connection', async () => {
    const h = setup();
    const s = await signedIn(h);
    const first = await (await exchange(h, s)).json();
    h.tick(10);
    const second = await (await refresh(h, s, first.refresh_token)).json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await mcp(h, second.access_token)).status).toBe(200);
    // two requests at once: the same old token again inside the minute still works
    h.tick(GRACE_SECONDS - 20);
    expect((await refresh(h, s, first.refresh_token)).status).toBe(200);
    // later it is a copy: refused, and the whole connection ends
    h.tick(30);
    expect((await refresh(h, s, first.refresh_token)).status).toBe(400);
    expect((await mcp(h, second.access_token)).status).toBe(401);
    expect((await refresh(h, s, second.refresh_token)).status).toBe(400);
  });

  test('a refresh token lasts 90 days', async () => {
    const h = setup();
    const s = await signedIn(h);
    const t = await (await exchange(h, s)).json();
    h.tick(90 * 86400 + 1);
    expect((await refresh(h, s, t.refresh_token)).status).toBe(400);
  });

  test('claims carry no approve or manage, and the agent id', async () => {
    const h = setup();
    const s = await signedIn(h, ['maps']);
    const t = await (await exchange(h, s)).json();
    const { authenticateAgent } = await import('../src/agents.js');
    const claims = await authenticateAgent(s.ctx, `Bearer ${t.access_token}`);
    expect(claims.scopes).toEqual(['read', 'write', 'spend']);
    expect(claims).toMatchObject({ app: 'agent', login: 'alice', connectors: ['maps'] });
  });

  test('the last use is kept, a write a minute at most', async () => {
    const h = setup();
    const s = await signedIn(h);
    const t = await (await exchange(h, s)).json();
    await mcp(h, t.access_token);
    h.tick(5);
    await mcp(h, t.access_token);
    expect((await h.db.prepare('SELECT last_used FROM agent_connections').first()).last_used).toBe(NOW);
    h.tick(60);
    await mcp(h, t.access_token);
    expect((await h.db.prepare('SELECT last_used FROM agent_connections').first()).last_used).toBe(NOW + 65);
  });
});
