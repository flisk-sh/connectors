// Acceptance: the connector is connected through the OAuth flow (start -> provider -> callback) and then
// called through /api/call, end to end, with a stubbed provider. The fixture is loaded like any other connector.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { DESC, ENV, NAME, URL_BASE, appAuth, createUpstream, harness, token } from './support.js';

const sha256b64url = (s) => createHash('sha256').update(s).digest('base64url');

async function connectFlow(h, { ret = 'https://chat.flisk.si/settings' } = {}) {
  const form = new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: ret });
  const start = await h.send(
    new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }),
  );
  return start;
}

describe('acceptance: connect start -> callback -> /api/call', () => {
  test('a connector goes through the provider and its read action answers, wrapped as untrusted', async () => {
    const up = createUpstream({ sse: true });
    const h = harness({ fetch: up.fetch });

    const start = await connectFlow(h);
    expect(start.status).toBe(200);
    const loc = new URL(start.headers.get('location'));
    expect(`${loc.origin}${loc.pathname}`).toBe(DESC.oauth.authorize);
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
    expect(loc.searchParams.get('client_id')).toBe(DESC.oauth.client);
    expect(loc.searchParams.get('resource')).toBe(DESC.oauth.resource);
    expect(loc.searchParams.has('client_secret')).toBe(false);
    const state = loc.searchParams.get('state');
    expect(state.length).toBeGreaterThan(20);

    const setCookie = start.headers.get('set-cookie');
    expect(setCookie.startsWith(`__Host-cx_${NAME}=`)).toBe(true);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) expect(setCookie).toContain(flag);
    const cookie = setCookie.split(';')[0];

    const back = await h.get(`/oauth/${NAME}/callback?code=the-code&state=${state}`, { headers: { cookie } });
    expect(back.status).toBe(303);
    expect(back.headers.get('location')).toBe(`https://chat.flisk.si/settings?connected=${NAME}`);
    expect(back.headers.get('set-cookie')).toContain('Max-Age=0');

    const exchange = up.state.calls.find((c) => c.url === DESC.oauth.token);
    const form = new URLSearchParams(exchange.init.body);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('the-code');
    expect(form.has('client_secret')).toBe(false);
    expect(sha256b64url(form.get('code_verifier'))).toBe(loc.searchParams.get('code_challenge'));

    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    const row = (await conns.json()).connections.find((c) => c.name === NAME);
    expect(row.status).toBe('connected');

    const call = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_list', args: {} },
      { auth: await appAuth(['read']) },
    );
    expect(call.status).toBe(200);
    const body = await call.json();
    expect(body.result.untrusted).toBe(true);
    expect(body.result.source).toBe(NAME);
    expect(body.result.data.items).toEqual([{ id: 1, name: 'Alpha' }]);
    const mcpCall = up.state.calls.find((c) => c.url === DESC.mcp && JSON.parse(c.init.body).method === 'tools/call');
    expect(mcpCall.init.headers.authorization).toBe('Bearer access-1');
    expect(up.state.toolCalls[0].name).toBe('list_items');
  });

  test('the callback refuses a wrong state, a missing cookie and a return URL off flisk.si', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    const start = await connectFlow(h);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const state = new URL(start.headers.get('location')).searchParams.get('state');

    expect((await h.get(`/oauth/${NAME}/callback?code=c&state=wrong`, { headers: { cookie } })).status).toBe(400);
    expect((await h.get(`/oauth/${NAME}/callback?code=c&state=${state}`)).status).toBe(400);

    for (const bad of ['https://evil.example/x', 'http://chat.flisk.si/x', 'https://chat.flisk.si.evil.example/x', 'https://u:p@chat.flisk.si/']) {
      const res = await connectFlow(h, { ret: bad });
      expect(res.status).toBe(400);
    }
    expect(up.state.calls.length).toBe(0);
  });

  test('a callback state is single-use: concurrent and repeat redemptions make one token exchange', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    const start = await connectFlow(h);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const cb = () => h.get(`/oauth/${NAME}/callback?code=Ni&state=${state}`, { headers: { cookie } });

    const answers = await Promise.all([cb(), cb(), cb(), cb()]);
    expect(answers.map((r) => r.status).sort()).toEqual([303, 400, 400, 400]);
    expect(up.state.calls.filter((c) => c.url === DESC.oauth.token).length).toBe(1);

    const replay = await cb();
    expect(replay.status).toBe(400);
    expect(replay.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(up.state.calls.filter((c) => c.url === DESC.oauth.token).length).toBe(1);
  });

  test('connect start needs the manage scope and an oauth connector', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const form = new URLSearchParams({ t: await token({ scopes: ['read'] }), return: 'https://chat.flisk.si/' });
    const res = await h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }));
    expect(res.status).toBe(403);
    const none = await h.send(
      new Request(`${URL_BASE}/connect/maps/start`, {
        method: 'POST', headers: { origin: 'https://chat.flisk.si' },
        body: new URLSearchParams({ t: await token(), return: 'https://chat.flisk.si/' }),
      }),
    );
    expect(none.status).toBe(404);
  });

  test('the public client document has no secret and its client_id is its own URL', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.get(`/oauth/${NAME}-client.json`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const doc = await res.json();
    expect(doc.client_id).toBe(DESC.oauth.client);
    expect(doc.token_endpoint_auth_method).toBe('none');
    expect(doc.redirect_uris).toEqual([DESC.oauth.redirect]);
    expect(JSON.stringify(doc)).not.toMatch(/secret/i);
  });

  test('a missing VAULT_KEY is 503 on connect start', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const form = new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: 'https://chat.flisk.si/' });
    const res = await h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }), {
      APP_SECRETS: ENV.APP_SECRETS,
    });
    expect(res.status).toBe(503);
  });
});

describe('connect is bound to the login that started it', () => {
  test('the grant lands under the starter login, not under another', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    const start = await connectFlow(h);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const cookie = start.headers.get('set-cookie').split(';')[0];
    await h.get(`/oauth/${NAME}/callback?code=c&state=${state}`, { headers: { cookie } });
    const alice = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await alice.json()).connections.find((c) => c.name === NAME).status).toBe('connected');
    const bob = await h.get('/api/connections', { auth: await appAuth(['read'], { login: 'bob' }) });
    expect((await bob.json()).connections.find((c) => c.name === NAME).status).toBe('not_connected');
  });
});

// A browser holds a form's redirects to the `form-action` of the page with the form (Chat's names only this service), so a 302 to
// the provider is stopped there. A page that moves on by itself is not.
describe('connect start goes on from a page of its own, not by a redirect', () => {
  test('the page names the provider address, escaped, and runs no script', async () => {
    const h = harness({ fetch: createUpstream({ sse: true }).fetch });
    const form = new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: 'https://chat.flisk.si/' });
    const res = await h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    const page = await res.text();
    const to = res.headers.get('location').replace(/&/g, '&amp;');
    expect(page).toContain(`<meta http-equiv="refresh" content="0;url=${to}">`);
    expect(page).not.toContain('<script');
  });
});
