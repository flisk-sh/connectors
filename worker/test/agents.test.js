// ADR 0128: outside agents sign in with OAuth on connectors.flisk.si (flag AGENTS_ENABLED).
import { describe, expect, test } from 'bun:test';
import { ENV, NOW, URL_BASE, harness } from './support.js';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { ACCESS_SECONDS, GRACE_SECONDS, clientNameFor, issueCode, matchCode, pendingRequest, sha256b64 } from '../src/agents.js';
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
  const ctx = { env: { ...ON, DB: h.db }, db: h.db, deps: h.deps, catalog: h.deps.catalog };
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

// The consent page (ADR 0128, step b).
async function atConsent(h, deps = {}) {
  const { body } = await registered(h);
  const auth = await h.get(authorizeUrl(body.client_id), { env: ON });
  const first = auth.headers.get('set-cookie').split(';')[0];
  const res = await h.send(form('/agent/return', { flisk_token: await loginToken() }, { cookie: first }), ON);
  const html = await res.text();
  return { res, html, client_id: body.client_id, cookie: res.headers.get('set-cookie')?.split(';')[0], nonce: /name="nonce" value="([^"]+)"/.exec(html)?.[1] };
}
const consentPost = (h, c, fields) => {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const x of [].concat(v)) body.append(k, x);
  return h.send(new Request(URL_BASE + '/agent/consent', { method: 'POST', headers: { cookie: c.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body }), ON);
};

describe('consent page', () => {
  test('says who signed in, whose company gets the answers, and ticks nothing', async () => {
    const h = setup();
    const c = await atConsent(h);
    expect(c.res.status).toBe(200);
    expect(c.html).toContain('<b>alice</b>');
    expect(c.html).toContain('login.flisk.si');
    expect(c.html).toContain('go to the company that runs Claude');
    expect(c.html).toContain('account.flisk.si');
    expect(c.html).toMatch(/type="checkbox" name="c" value="maps"/);
    expect(c.html).not.toMatch(/checked/i);
    expect(c.html).not.toContain('Evil Corp');
    expect(c.res.headers.get('set-cookie')).toMatch(/SameSite=Strict/);
    expect(c.res.headers.get('content-security-policy')).not.toContain('form-action');
  });

  test('a connector that holds other people\'s data says so next to its box', async () => {
    const catalog = setup().deps.catalog;
    const withNote = { names: () => catalog.names(), get: (n) => (n === 'maps' ? { ...catalog.get(n), othersData: 'Shows <b>visitors</b> of other people\'s sites.' } : catalog.get(n)), capability: catalog.capability };
    const h = setup({ catalog: withNote });
    const c = await atConsent(h);
    expect(c.html).toContain('Shows &lt;b&gt;visitors&lt;/b&gt; of other people&#39;s sites.');
  });

  test('Allow with ticks sends a code to the agent and stores the ticks by name', async () => {
    const h = setup();
    const c = await atConsent(h);
    const res = await consentPost(h, c, { nonce: c.nonce, decision: 'allow', c: ['maps', 'not-a-connector'] });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location'));
    expect(to.origin + to.pathname).toBe(CLAUDE);
    expect(to.searchParams.get('state')).toBe('st');
    const t = await (await h.send(form('/agent/token', { grant_type: 'authorization_code', code: to.searchParams.get('code'), redirect_uri: CLAUDE, client_id: c.client_id, code_verifier: verifier }), ON)).json();
    expect(t.access_token).toStartWith('fat_');
    const conn = await h.db.prepare('SELECT * FROM agent_connections').first();
    expect(JSON.parse(conn.connectors)).toEqual(['maps']);
    expect([conn.login, conn.github_id, conn.client_name]).toEqual(['alice', 42, 'Claude']);
  });

  test('nothing ticked asks again; Cancel says access_denied and issues nothing', async () => {
    const h = setup();
    const c = await atConsent(h);
    const none = await consentPost(h, c, { nonce: c.nonce, decision: 'allow' });
    expect(none.status).toBe(400);
    expect(await none.text()).toContain('Tick at least one');
    const deny = await consentPost(h, c, { nonce: c.nonce, decision: 'deny', c: 'maps' });
    expect(new URL(deny.headers.get('location')).searchParams.get('error')).toBe('access_denied');
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_tokens').first()).n).toBe(0);
  });

  test('a post without this page\'s cookie and nonce is refused', async () => {
    const h = setup();
    const c = await atConsent(h);
    expect((await consentPost(h, c, { nonce: 'wrong', decision: 'allow', c: 'maps' })).status).toBe(400);
    expect((await consentPost(h, { cookie: 'x=1' }, { nonce: c.nonce, decision: 'allow', c: 'maps' })).status).toBe(400);
    // the cookie from before login returned has no person in it
    const { body } = await registered(h);
    const early = (await h.get(authorizeUrl(body.client_id), { env: ON })).headers.get('set-cookie').split(';')[0];
    expect((await consentPost(h, { cookie: early }, { nonce: c.nonce, decision: 'allow', c: 'maps' })).status).toBe(400);
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_tokens').first()).n).toBe(0);
  });
});

describe('GitHub id', () => {
  test('the id is stored with the login', async () => {
    const h = setup();
    const c = await atConsent(h);
    const res = await consentPost(h, c, { nonce: c.nonce, decision: 'allow', c: 'maps' });
    await h.send(form('/agent/token', { grant_type: 'authorization_code', code: new URL(res.headers.get('location')).searchParams.get('code'), redirect_uri: CLAUDE, client_id: c.client_id, code_verifier: verifier }), ON);
    expect((await h.db.prepare('SELECT github_id FROM agent_connections').first()).github_id).toBe(42);
  });

  test('the same login signing in with another id ends the connections kept for the old id, and only those', async () => {
    const h = setup();
    const old = await signedIn(h);
    const t = await (await exchange(h, old)).json();
    const stranger = await signedIn(h); // alice, id 42, signs in again: nothing is dropped
    expect((await mcp(h, t.access_token)).status).toBe(200);
    await h.db.prepare("INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES ('bob-1', 'bob', 7, 'Claude', '[]', 1)").run();
    expect(stranger.code).toBeTruthy();
    // now "alice" comes back as id 999
    const { body } = await registered(h);
    const cookie = (await h.get(authorizeUrl(body.client_id), { env: ON })).headers.get('set-cookie').split(';')[0];
    const res = await h.send(form('/agent/return', { flisk_token: await loginToken({ id: 999 }) }, { cookie }), ON);
    expect(res.status).toBe(200);
    expect((await mcp(h, t.access_token)).status).toBe(401);
    expect((await h.db.prepare("SELECT revoked_at FROM agent_connections WHERE id = 'bob-1'").first()).revoked_at).toBeNull();
  });
});

describe("other people's data has its own tick (ADR 0134)", () => {
  const env = { ...ON, FS1_KEY_202612220000: 'x' };
  const withAnalytics = async (h, fields) => {
    const { body } = await registered(h);
    const auth = await h.get(authorizeUrl(body.client_id), { env });
    const first = auth.headers.get('set-cookie').split(';')[0];
    const page = await h.send(form('/agent/return', { flisk_token: await loginToken() }, { cookie: first }), env);
    const html = await page.text();
    const c = { cookie: page.headers.get('set-cookie').split(';')[0] };
    const nonce = /name="nonce" value="([^"]+)"/.exec(html)[1];
    const post = new URLSearchParams([['nonce', nonce], ['decision', 'allow'], ...fields]);
    await h.send(new Request(URL_BASE + '/agent/consent', { method: 'POST', headers: { cookie: c.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: post }), env);
    return { html };
  };

  test('the page offers a second box that ticking the connector does not tick', async () => {
    const h = setup({ catalog: createCatalog(CATALOG) });
    const { html } = await withAnalytics(h, [['c', 'analytics']]);
    expect(html).toContain('name="o" value="analytics"');
    expect(html).toContain('Find visitors who may be stuck');
    expect(html).not.toMatch(/checked/i);
  });

  test('the gateway refuses visitor data without it', async () => {
    const h = setup({ catalog: createCatalog(CATALOG) });
    const { runCall } = await import('../src/gateway.js');
    const claims = { login: 'alice', app: 'agent', agent: 'a1', scopes: ['read'], connectors: ['analytics'] };
    const ctx = { env, db: h.db, deps: h.deps, catalog: h.deps.catalog };
    expect((await runCall(ctx, claims, 'analytics', 'stuck_visitors', {})).body).toMatchObject({ error: 'not_ticked', allow_at: 'https://account.flisk.si/agents/add?agent=a1&connector=analytics' });
    const ticked = { ...claims, connectors: ['analytics', 'analytics:others'] };
    expect((await runCall(ctx, ticked, 'analytics', 'stuck_visitors', {})).body.error).not.toBe('not_ticked');
  });
});

describe('an app on the person\'s own computer: flisk login (ADR 0153)', () => {
  const HERE = 'http://127.0.0.1:4567/callback';
  async function atPage(h, extra = {}) {
    const { body } = await registered(h, [HERE]);
    const auth = await h.get(authorizeUrl(body.client_id, { redirect_uri: HERE, ...extra }), { env: ON });
    const to = new URL(auth.headers.get('location'));
    if (to.origin === 'http://127.0.0.1:4567') return { to };
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    const res = await h.send(form('/agent/return', { flisk_token: await loginToken() }, { cookie }), ON);
    const html = await res.text();
    return { client_id: body.client_id, status: res.status, location: res.headers.get('location'), html, nonce: html.match(/name="nonce" value="([^"]+)"/)?.[1], cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  const allow = (h, c, ticks) => {
    const fields = new URLSearchParams([['nonce', c.nonce], ['decision', 'allow'], ...ticks.map((t) => ['c', t])]);
    return h.send(form('/agent/consent', fields, { cookie: c.cookie }), ON);
  };
  const tokens = async (h, c) => {
    const code = new URL((await allow(h, c, ['maps'])).headers.get('location')).searchParams.get('code');
    return (await exchange(h, { ...c, code }, { redirect_uri: HERE })).json();
  };
  const revoke = (h, token) => h.send(form('/agent/revoke', { token }), ON);

  test('the code is fixed by the challenge; flisk-cli checks the same pair', async () => {
    expect(await matchCode('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe('MPSN-WVDN');
  });

  test('the page shows the code, and does not claim that a company reads the answers', async () => {
    const c = await atPage(setup());
    expect(c.html).toContain(await matchCode(challenge));
    expect(c.html).toContain('go to that app');
    expect(c.html).not.toContain('its AI model reads them');
  });

  test('claude.ai gets no code', async () => {
    expect((await atConsent(setup())).html).not.toContain('showed a code');
  });

  test('the page lists only what the app asked for, still not ticked, and a hand-made form cannot add more', async () => {
    const h = setup();
    const c = await atPage(h, { connectors: 'maps' });
    expect([...c.html.matchAll(/name="c" value="([^"]+)"/g)].map((m) => m[1])).toEqual(['maps']);
    expect(c.html).not.toMatch(/checked/i);
    const all = [...(await atPage(h)).html.matchAll(/name="c" value="([^"]+)"/g)].map((m) => m[1]);
    const other = all.find((n) => n !== 'maps');
    expect(other).toBeTruthy();
    expect((await allow(h, c, [other])).status).toBe(400);
  });

  test('a connector Flisk does not offer, or a malformed list, goes back to the app as an error', async () => {
    const h = setup();
    const none = await atPage(h, { connectors: 'nope' });
    expect(none.status).toBe(302);
    const back = new URL(none.location);
    expect(back.origin + back.pathname).toBe(HERE);
    expect([back.searchParams.get('error'), back.searchParams.get('state')]).toEqual(['invalid_scope', 'st']);
    expect((await atPage(h, { connectors: 'a b' })).to.searchParams.get('error')).toBe('invalid_request');
  });

  test('the token answer says who signed in', async () => {
    const h = setup();
    expect((await tokens(h, await atPage(h))).login).toBe('alice');
  });

  test.each(['access_token', 'refresh_token'])('signing out with the %s ends the connection', async (kind) => {
    const h = setup();
    const c = await atPage(h);
    const t = await tokens(h, c);
    expect((await mcp(h, t.access_token)).status).toBe(200);
    expect((await revoke(h, t[kind])).status).toBe(200);
    expect((await mcp(h, t.access_token)).status).toBe(401);
    expect((await refresh(h, c, t.refresh_token)).status).toBe(400);
  });

  test('an unknown token changes nothing, and a missing one is an error', async () => {
    const h = setup();
    const t = await tokens(h, await atPage(h));
    expect((await revoke(h, 'fat_unknown')).status).toBe(200);
    expect((await revoke(h, '')).status).toBe(400);
    expect((await mcp(h, t.access_token)).status).toBe(200);
  });
});
