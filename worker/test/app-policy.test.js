// ADR 0123: a connect start must come from the token's own app, and each app has a list of what it may do.
import { describe, expect, test } from 'bun:test';
import { ENV, NAME, SECRETS, URL_BASE, createUpstream, harness, token } from './support.js';

const secrets = { ...SECRETS, build: 'build-secret-value' };
const env = { ...ENV, APP_SECRETS: JSON.stringify(secrets) };
const tokenFor = (app, scopes) => token({ app, scopes }, secrets[app]);
// harness() sends with ENV; these tests need the build secret too.
function withBuild(deps) {
  const h = harness(deps);
  return {
    ...h,
    send: (req) => h.send(req, env),
    get: (path, o) => h.get(path, { ...o, env }),
    post: (path, body, o) => h.post(path, body, { ...o, env }),
  };
}
const appAuthFor = async (app, scopes) => `App ${await tokenFor(app, scopes)}`;

async function start(h, { app = 'chat', origin } = {}) {
  const body = new URLSearchParams({ t: await tokenFor(app, ['manage']), return: 'https://chat.flisk.si/' });
  const headers = origin === undefined ? {} : { origin };
  return h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', body, headers }));
}

describe('connect start: Origin', () => {
  test("the token's own app may start", async () => {
    const h = withBuild({ fetch: createUpstream().fetch });
    expect((await start(h, { app: 'chat', origin: 'https://chat.flisk.si' })).status).toBe(302);
    expect((await start(h, { app: 'account', origin: 'https://account.flisk.si' })).status).toBe(302);
  });

  test('any other Origin, or none, is refused and sets no cookie', async () => {
    const h = withBuild({ fetch: createUpstream().fetch });
    for (const origin of [undefined, 'null', 'https://evil.example', 'https://pages.flisk.si', 'https://account.flisk.si', 'http://chat.flisk.si']) {
      const res = await start(h, { app: 'chat', origin });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'origin' });
      expect(res.headers.get('set-cookie')).toBe(null);
    }
  });
});

describe('per-app allow list', () => {
  const call = async (h, app, scopes, body) => h.post('/api/call', body, { auth: await appAuthFor(app, scopes) });
  const read = { connector: NAME, action: 'items_list', args: {} };

  test('account may list, revoke and approve (ADR 0128), but may not call or write', async () => {
    const h = withBuild({ fetch: createUpstream().fetch });
    expect((await h.get('/api/connections', { auth: await appAuthFor('account', ['read']) })).status).toBe(200);
    expect((await h.post('/api/revoke-all', {}, { auth: await appAuthFor('account', ['manage']) })).status).toBe(200);

    const called = await call(h, 'account', ['read'], read);
    expect(called.status).toBe(403);
    expect(await called.json()).toEqual({ error: 'app_not_allowed' });

    const approve = await h.post('/api/pending/abc/approve', {}, { auth: await appAuthFor('account', ['approve']) });
    // ADR 0128 gives account the scope approve, for outside agents' changes only: a row it does not own is 404.
    expect(approve.status).toBe(404);
  });

  test('an app with nothing granted yet cannot call, connect or revoke', async () => {
    const h = withBuild({ fetch: createUpstream().fetch });
    expect((await call(h, 'build', ['read'], read)).status).toBe(403);
    expect((await start(h, { app: 'build', origin: 'https://build.flisk.si' })).status).toBe(403);
    expect((await h.post('/api/revoke-all', {}, { auth: await appAuthFor('build', ['manage']) })).status).toBe(403);
  });

  test('every listed app may run an open read', async () => {
    const h = withBuild({ fetch: createUpstream().fetch });
    for (const app of ['account', 'build']) {
      const res = await call(h, app, ['read'], { connector: 'maps', action: 'places', args: {} });
      expect((await res.json()).error).not.toBe('app_not_allowed');
    }
  });

  test('the widget list applies the same limits: an unlisted app is refused', async () => {
    const appPolicy = {};
    const h = withBuild({ fetch: createUpstream().fetch, appPolicy });
    const res = await h.post('/embed/api/connections', { t: await tokenFor('build', ['read']) }, { headers: { origin: URL_BASE } });
    expect(res.status).toBe(403);
  });

  test('chat still reaches the connector (here: not connected, not refused)', async () => {
    const h = withBuild({ fetch: createUpstream().fetch });
    const res = await call(h, 'chat', ['read'], read);
    expect((await res.json()).error).not.toBe('app_not_allowed');
  });

  test('a listed connector is allowed and any other is not, on /api/call and on a write', async () => {
    const appPolicy = { build: { origin: 'https://build.flisk.si', scopes: ['read', 'write'], call: ['maps'], connect: [] } };
    const h = withBuild({ fetch: createUpstream().fetch, appPolicy });
    for (const body of [read, { connector: NAME, action: 'items_remove', args: {} }]) {
      const res = await call(h, 'build', ['read', 'write'], body);
      expect(await res.json()).toEqual({ error: 'app_not_allowed' });
    }
  });
});
