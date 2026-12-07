// Acceptance: the commerce storefront is connected through login.flisk.si (ADR 0106, the login-brokered connect), then its
// reads run through the gateway with the stored grant and its cart writes wait for an approval with a readable summary.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { COMMERCE_BASE } from '../src/adapters/commerce.js';
import { signAppToken } from '../src/app-token.js';
import { isLoginBrokered } from '../src/login-connect.js';
import { saveGrant } from '../src/vault.js';
import { appAuth, ENV, harness, NOW, SECRETS, URL_BASE } from './support.js';

const NAME = 'commerce';
const GRANT = 't1.grant_SECRET_value_123';
const FIELD = 'flisk_commerce_storefront_grant';
const money = (c) => ({ centAmount: c, currencyCode: 'EUR', fractionDigits: 2 });
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stubbed login proxy: every Thor operation answers the same ProductGrid data, and the calls are recorded.
function proxy() {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return reply({ data: { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
  };
  return { fetch, calls };
}

const harnessFor = (fetch) => harness({ catalog: createCatalog(CATALOG), fetch });

// The stored commerce grant for alice: a cart write is refused up front without one, so the approval tests need it.
const seedGrant = (h) => saveGrant(h.db, ENV, 'alice', NAME, { access: GRANT, refresh: '', expires: null }, NOW);

// login signs its own token for the consenting login with the "login" app secret. Chat's secret is not a login secret.
const LOGIN_SECRET = 'login-secret-value';
const LOGIN_ENV = { ...ENV, APP_SECRETS: JSON.stringify({ ...SECRETS, login: LOGIN_SECRET }) };
const loginToken = (login = 'alice', over = {}, secret = LOGIN_SECRET) =>
  signAppToken({ app: 'login', login, exp: NOW + 60, scopes: [], ...over }, secret);
const finish = (h, req, env = LOGIN_ENV) => h.send(req, env);

async function startConnect(h, { ret = 'https://chat.flisk.si/', scopes = ['manage'], login = 'alice' } = {}) {
  const { token } = await import('./support.js');
  const form = new URLSearchParams({ t: await token({ scopes, login }), return: ret });
  return h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }));
}

// login's form post. owner is the login whose consent login posted (its token names that login); flisk_token null omits the field.
async function doneRequest(state, cookie, grant, { owner = 'alice', flisk_token } = {}) {
  const form = new FormData();
  if (grant !== undefined) form.set(FIELD, grant);
  if (flisk_token !== null) form.set('flisk_token', flisk_token ?? (await loginToken(owner)));
  return new Request(`${URL_BASE}/connect/${NAME}/done?s=${state}`, { method: 'POST', body: form, headers: cookie ? { cookie } : {} });
}

describe('login-brokered connect for commerce', () => {
  test('commerce is login-brokered; the OAuth connectors are not', () => {
    expect(isLoginBrokered(CATALOG.commerce)).toBe(true);
    expect(isLoginBrokered(CATALOG.linear)).toBe(false);
    expect(isLoginBrokered({ kind: 'user-key', auth: 'login.flisk.si' })).toBe(false);
  });

  test('start sends the visitor to login with connect=commerce-storefront and a done return on this origin, and sets a SameSite=None state cookie', async () => {
    const h = harnessFor(proxy().fetch);
    const start = await startConnect(h);
    expect(start.status).toBe(302);
    const loc = new URL(start.headers.get('location'));
    expect(loc.origin).toBe('https://login.flisk.si');
    expect(loc.pathname).toBe('/start');
    expect(loc.searchParams.get('connect')).toBe('commerce-storefront');
    const ret = new URL(loc.searchParams.get('return'));
    expect(`${ret.origin}${ret.pathname}`).toBe(`${URL_BASE}/connect/${NAME}/done`);
    expect(ret.searchParams.get('s').length).toBeGreaterThan(20);
    const setCookie = start.headers.get('set-cookie');
    expect(setCookie.startsWith(`__Host-cx_${NAME}=`)).toBe(true);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=None', 'Path=/', 'Max-Age=600']) expect(setCookie).toContain(flag);
  });

  test('start needs the manage scope and a safe return URL', async () => {
    const h = harnessFor(proxy().fetch);
    expect((await startConnect(h, { scopes: ['read'] })).status).toBe(403);
    for (const bad of ['https://evil.example/x', 'http://chat.flisk.si/x', 'https://u:p@chat.flisk.si/']) {
      expect((await startConnect(h, { ret: bad })).status).toBe(400);
    }
  });

  test('done stores the grant under the starter login, and a read then runs with it through the gateway', async () => {
    const p = proxy();
    const h = harnessFor(p.fetch);
    const start = await startConnect(h);
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];

    const done = await finish(h, await doneRequest(state, cookie, GRANT));
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('https://chat.flisk.si/?connected=commerce');
    expect(done.headers.get('set-cookie')).toContain('Max-Age=0');
    const answer = await done.text();
    expect(answer).not.toContain(GRANT);

    const alice = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await alice.json()).connections.find((c) => c.name === NAME).status).toBe('connected');
    const bob = await h.get('/api/connections', { auth: await appAuth(['read'], { login: 'bob' }) });
    expect((await bob.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');

    const call = await h.post('/api/call', { connector: NAME, action: 'products_list', args: {} }, { auth: await appAuth(['read']) });
    expect(call.status).toBe(200);
    expect((await call.json()).result.untrusted).toBe(true);
    expect(p.calls[0].url).toBe(`${COMMERCE_BASE}/storefront/graphql`);
    expect(p.calls[0].init.headers.authorization).toBe(`Bearer ${GRANT}`);
  });

  test('done consumes the pending state on first use: a repeat with the same state and cookie is refused and stores nothing more', async () => {
    const h = harnessFor(proxy().fetch);
    const start = await startConnect(h);
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];

    const first = await finish(h, await doneRequest(state, cookie, GRANT));
    expect(first.headers.get('location')).toBe('https://chat.flisk.si/?connected=commerce');
    const again = await finish(h, await doneRequest(state, cookie, 't1.replayed_grant_value'));
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: 'state' });
    expect(again.headers.get('location')).toBeNull();
    const row = h.db.raw.query('SELECT login, connector, grant_enc FROM grants WHERE connector = ?').all(NAME);
    expect(row.length).toBe(1);
  });

  test('done refuses a wrong state, a missing state cookie and a missing cookie, and stores nothing', async () => {
    const h = harnessFor(proxy().fetch);
    const start = await startConnect(h);
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    expect((await finish(h, await doneRequest('wrong-state', cookie, GRANT))).status).toBe(400);
    expect((await finish(h, await doneRequest(state, undefined, GRANT))).status).toBe(400);
    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await conns.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');
  });

  test('done with no t1 grant sends the visitor back with connect_error and stores nothing', async () => {
    const h = harnessFor(proxy().fetch);
    const start = await startConnect(h);
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const res = await finish(h, await doneRequest(state, cookie, 'not-a-grant'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://chat.flisk.si/?connect_error=commerce');
    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await conns.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');
  });

  test('done stores nothing when login\'s token names another login than the starter (Bob consents in Alice\'s browser)', async () => {
    const p = proxy();
    const h = harnessFor(p.fetch);
    const start = await startConnect(h, { login: 'alice' });
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];

    const res = await finish(h, await doneRequest(state, cookie, GRANT, { owner: 'bob' }));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://chat.flisk.si/?connect_error=commerce');
    const alice = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await alice.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');
    const call = await h.post('/api/call', { connector: NAME, action: 'products_list', args: {} }, { auth: await appAuth(['read']) });
    expect(call.status).toBe(409);
    expect(p.calls.length).toBe(0);
  });

  test('done stores nothing when login\'s token is missing, unsigned by login, from another app, or expired', async () => {
    const h = harnessFor(proxy().fetch);
    const start = await startConnect(h, { login: 'alice' });
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const bad = [
      null,
      'login-token-not-checked-here',
      await loginToken('alice', {}, 'not-the-login-secret'),
      await signAppToken({ app: 'chat', login: 'alice', exp: NOW + 60, scopes: [] }, SECRETS.chat),
      await loginToken('alice', { exp: NOW - 1 }),
    ];
    for (const flisk_token of bad) {
      const res = await finish(h, await doneRequest(state, cookie, GRANT, { flisk_token }));
      expect(res.headers.get('location')).toBe('https://chat.flisk.si/?connect_error=commerce');
    }
    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await conns.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');
  });

  test('done stores nothing when this deployment has no login app secret, so the connect fails closed', async () => {
    const h = harnessFor(proxy().fetch);
    const start = await startConnect(h, { login: 'alice' });
    const state = new URL(new URL(start.headers.get('location')).searchParams.get('return')).searchParams.get('s');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const res = await finish(h, await doneRequest(state, cookie, GRANT), ENV);
    expect(res.headers.get('location')).toBe('https://chat.flisk.si/?connect_error=commerce');
    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await conns.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');
  });

  test('done is not offered for a connector that is not login-brokered', async () => {
    const h = harnessFor(proxy().fetch);
    const res = await h.send(new Request(`${URL_BASE}/connect/linear/done?s=x`, { method: 'POST', body: new FormData() }));
    expect(res.status).toBe(404);
  });
});

describe('a cart write waits for an approval that says what it does', () => {
  test('cart_add_line answers 202 with a readable summary built from its args', async () => {
    const p = proxy();
    const h = harnessFor(p.fetch);
    await seedGrant(h);
    const res = await h.post(
      '/api/call',
      { connector: NAME, action: 'cart_add_line', args: { cartId: 'cart-1', variantId: 'v1', quantity: 2 } },
      { auth: await appAuth(['read', 'write']) },
    );
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.pending.summary).toBe('Add 2 of variant v1 to cart cart-1');
    expect(p.calls.length).toBe(0);
  });

  test('cart_create has its own approval line, and a cart_add_line missing an arg is refused 400 before it is parked', async () => {
    const h = harnessFor(proxy().fetch);
    await seedGrant(h);
    const res = await h.post('/api/call', { connector: NAME, action: 'cart_create', args: {} }, { auth: await appAuth(['read', 'write']) });
    expect((await res.json()).pending.summary).toBe("Create a new empty cart on the shop's Thor store");
    const line = await h.post('/api/call', { connector: NAME, action: 'cart_add_line', args: { cartId: 'c' } }, { auth: await appAuth(['read', 'write']) });
    expect(line.status).toBe(400);
    expect(await line.json()).toMatchObject({ error: 'args' });
  });

  test('a read with no grant is refused 409 and is not a pending write', async () => {
    const h = harnessFor(proxy().fetch);
    const res = await h.post('/api/call', { connector: NAME, action: 'products_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(409);
  });
});
