import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeD1 } from './fake-d1.js';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { signAppToken } from '../src/app-token.js';
import { saveGrant, markNeedsReconnect } from '../src/vault.js';
import { handle } from '../src/index.js';
import { statusOf } from '../src/connections.js';

const NOW = 1_800_000_000;
const SECRETS = { chat: 'chat-secret-value', account: 'account-secret-value' };
const ENV = { VAULT_KEY: 'vault-key-for-tests-0123456789', APP_SECRETS: JSON.stringify(SECRETS) };
const GRANT = { access: 'a', refresh: 'r', expires: NOW + 3600 };
const URL_BASE = 'https://connectors.flisk.si';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixtureSource = {};
for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith('.json'))) {
  fixtureSource[f.slice(0, -5)] = JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'));
}
const catalog = createCatalog({
  ...fixtureSource,
  thor: { ...fixtureSource.fake, service: 'thor' },
  maps: { service: 'maps', auth: 'none', origin: 'https://maps.example', capabilities: [{ id: 'places', title: 'Places', does: 'x', access: 'read', http: 'GET /places' }] },
  fleet: { service: 'fleet', auth: 'fleet-key', origin: 'https://fleet.example', capabilities: [{ id: 'pod', title: 'Pod', does: 'x', access: 'spend', http: 'POST /pods' }] },
  linear: { service: 'linear', auth: 'linear-oauth', origin: 'https://linear.example', capabilities: [{ id: 'issues', title: 'Issues', does: 'x', access: 'read', http: 'GET /issues' }] },
  pasted: { service: 'pasted', auth: 'token', origin: 'https://pasted.example', capabilities: [{ id: 'a', title: 'A', does: 'x', access: 'read', http: 'GET /a' }] },
});
const deps = { now: () => NOW, catalog, fetch: () => Promise.reject(new Error('no network in tests')) };

const token = (over = {}, secret = SECRETS.chat) =>
  signAppToken({ app: 'chat', login: 'alice', exp: NOW + 60, scopes: ['read', 'manage'], ...over }, secret);

async function call(path, { method = 'GET', auth, headers = {}, env = ENV, db, body } = {}) {
  const h = { ...headers };
  if (auth !== undefined) h.Authorization = auth;
  const req = new Request(URL_BASE + path, { method, headers: h, body });
  return handle(req, { ...env, DB: db }, deps);
}

async function seeded() {
  const db = createFakeD1();
  await saveGrant(db, ENV, 'alice', 'thor', GRANT, NOW);
  await saveGrant(db, ENV, 'alice', 'linear', GRANT, NOW);
  await saveGrant(db, ENV, 'alice', 'fake', GRANT, NOW);
  await markNeedsReconnect(db, 'alice', 'fake', 'invalid_grant', NOW);
  return db;
}

describe('GET /api/connections', () => {
  test('statuses per kind', async () => {
    const db = await seeded();
    const res = await call('/api/connections', { auth: `App ${await token()}`, db });
    expect(res.status).toBe(200);
    const { connections } = await res.json();
    const by = Object.fromEntries(connections.map((c) => [c.name, c]));
    expect(by.fake).toMatchObject({ kind: 'oauth', status: 'needs_reconnect', actions: 1 });
    expect(by.thor).toMatchObject({ kind: 'oauth', status: 'connected' });
    expect(by.linear).toMatchObject({ kind: 'user-key', status: 'connected' });
    expect(by.maps).toMatchObject({ kind: 'none', status: 'available' });
    // fleet has no adapter in this fixture (production's fleet-computers has one), so it is not wired.
    expect(by.fleet).toMatchObject({ kind: 'platform', status: 'not_wired' });
    expect(by.pasted).toMatchObject({ kind: 'user-key', status: 'not_connected' });
  });

  test('an oauth connector with no row is not_connected, and the row shape is name/kind/title/status/actions', async () => {
    const db = createFakeD1();
    const res = await call('/api/connections', { auth: `App ${await token()}`, db });
    const { connections } = await res.json();
    const fake = connections.find((c) => c.name === 'fake');
    expect(Object.keys(fake).sort()).toEqual(['actions', 'kind', 'name', 'status', 'title']);
    expect(fake.status).toBe('not_connected');
  });

  test('statusOf: a revoked row is not_connected even if status says ok', () => {
    expect(statusOf('oauth', { status: 'ok', grant_enc: 'v1.x.y', revoked_at: 'now' })).toBe('not_connected');
    expect(statusOf('platform', null)).toBe('available');
  });

  test('the real catalog answers too (thor is oauth)', async () => {
    const db = createFakeD1();
    const res = await handle(
      new Request(URL_BASE + '/api/connections', { headers: { Authorization: `App ${await token()}` } }),
      { ...ENV, DB: db },
      { ...deps, catalog: createCatalog(CATALOG) },
    );
    const thor = (await res.json()).connections.find((c) => c.name === 'thor');
    expect(thor.kind).toBe('oauth');
  });

  test('no App token is 401; a bad token is 401; an expired token is 401', async () => {
    const db = createFakeD1();
    expect((await call('/api/connections', { db })).status).toBe(401);
    expect((await call('/api/connections', { auth: 'Bearer x', db })).status).toBe(401);
    expect((await call('/api/connections', { auth: `App ${await token({ exp: NOW })}`, db })).status).toBe(401);
  });

  test('a token without the read scope is 403', async () => {
    const db = createFakeD1();
    const res = await call('/api/connections', { auth: `App ${await token({ scopes: ['write'] })}`, db });
    expect(res.status).toBe(403);
  });

  test('a missing VAULT_KEY is 503, never an empty-string key', async () => {
    const db = createFakeD1();
    const env = { APP_SECRETS: ENV.APP_SECRETS };
    const res = await call('/api/connections', { auth: `App ${await token()}`, db, env });
    expect(res.status).toBe(503);
  });

  test('answers are no-store JSON', async () => {
    const db = createFakeD1();
    const res = await call('/api/connections', { auth: `App ${await token()}`, db });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
  });
});

describe('POST /api/revoke-all', () => {
  test('marks every row of the login revoked and answers the count', async () => {
    const db = await seeded();
    const res = await call('/api/revoke-all', { method: 'POST', auth: `App ${await token({ scopes: ['manage'] })}`, db });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: 3 });
    const after = await call('/api/connections', { auth: `App ${await token()}`, db });
    const { connections } = await after.json();
    expect(connections.find((c) => c.name === 'thor').status).toBe('not_connected');
    expect(connections.find((c) => c.name === 'linear').status).toBe('not_connected');
  });

  test('revoke-all needs the manage scope', async () => {
    const db = await seeded();
    const res = await call('/api/revoke-all', { method: 'POST', auth: `App ${await token({ scopes: ['read'] })}`, db });
    expect(res.status).toBe(403);
  });

  test('revoke-all only touches the caller login', async () => {
    const db = await seeded();
    await saveGrant(db, ENV, 'bob', 'linear', GRANT, NOW);
    await call('/api/revoke-all', { method: 'POST', auth: `App ${await token({ scopes: ['manage'] })}`, db });
    const bob = await call('/api/connections', { auth: `App ${await token({ login: 'bob' })}`, db });
    expect((await bob.json()).connections.find((c) => c.name === 'linear').status).toBe('connected');
  });

  test('revoke-all with a missing VAULT_KEY is 503', async () => {
    const db = await seeded();
    const res = await call('/api/revoke-all', {
      method: 'POST',
      auth: `App ${await token({ scopes: ['manage'] })}`,
      db,
      env: { APP_SECRETS: ENV.APP_SECRETS },
    });
    expect(res.status).toBe(503);
  });
});

describe('POST /api/revoke', () => {
  const revoke = async (db, connector, scopes = ['manage'], login) =>
    call('/api/revoke', { method: 'POST', auth: `App ${await token({ scopes, ...(login ? { login } : {}) })}`, db, body: JSON.stringify({ connector }) });

  test('revokes only the named connector of the caller', async () => {
    const db = await seeded();
    await saveGrant(db, ENV, 'bob', 'linear', GRANT, NOW);
    const res = await revoke(db, 'linear');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: 1 });
    const { connections } = await (await call('/api/connections', { auth: `App ${await token()}`, db })).json();
    expect(connections.find((c) => c.name === 'linear').status).toBe('not_connected');
    expect(connections.find((c) => c.name === 'thor').status).toBe('connected');
    const bob = await call('/api/connections', { auth: `App ${await token({ login: 'bob' })}`, db });
    expect((await bob.json()).connections.find((c) => c.name === 'linear').status).toBe('connected');
  });

  test('needs the manage scope, a known connector and JSON', async () => {
    const db = await seeded();
    expect((await revoke(db, 'linear', ['read'])).status).toBe(403);
    expect((await revoke(db, 'nope')).status).toBe(404);
    const bad = await call('/api/revoke', { method: 'POST', auth: `App ${await token({ scopes: ['manage'] })}`, db, body: 'x' });
    expect(bad.status).toBe(400);
  });

  test('a connector with no grant answers 0', async () => {
    const db = createFakeD1();
    expect(await (await revoke(db, 'linear')).json()).toEqual({ revoked: 0 });
  });
});

describe('browser refusal and routing', () => {
  test('a request with an Origin header is refused 403 on /api/* and /mcp', async () => {
    const db = createFakeD1();
    const auth = `App ${await token()}`;
    const headers = { Origin: 'https://chat.flisk.si' };
    expect((await call('/api/connections', { auth, db, headers })).status).toBe(403);
    expect((await call('/api/revoke-all', { method: 'POST', auth, db, headers })).status).toBe(403);
    expect((await call('/mcp', { method: 'POST', auth, db, headers })).status).toBe(403);
  });

  test('a person who opens the site gets a page, and /health answers ok', async () => {
    const db = createFakeD1();
    const home = await call('/', { db });
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toMatch(/text\/html/);
    expect(await home.text()).toContain('/mcp');
    expect(await (await call('/health', { db })).json()).toEqual({ status: 'ok' });
    const icon = await call('/favicon.ico', { db });
    expect([icon.status, icon.headers.get('content-type')]).toEqual([200, 'image/x-icon']);
    expect([...new Uint8Array(await icon.arrayBuffer()).slice(0, 4)]).toEqual([0, 0, 1, 0]);
    expect((await call('/', { method: 'POST', db })).status).toBe(405);
  });

  test('a search engine gets the sitemap, and robots.txt names it', async () => {
    const db = createFakeD1();
    const map = await call('/sitemap.xml', { db });
    expect([map.status, map.headers.get('content-type')]).toEqual([200, 'application/xml; charset=utf-8']);
    expect(Array.from((await map.text()).matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1])).toEqual([`${URL_BASE}/`]);
    expect(await (await call('/robots.txt', { db })).text()).toContain(`\nSitemap: ${URL_BASE}/sitemap.xml\n`);
    expect((await call('/sitemap.xml', { method: 'POST', db })).status).toBe(405);
  });

  test('unknown paths are 404 and wrong methods are 405', async () => {
    const db = createFakeD1();
    expect((await call('/nope', { db })).status).toBe(404);
    expect((await call('/api/connections', { method: 'POST', auth: `App ${await token()}`, db })).status).toBe(405);
  });
});
