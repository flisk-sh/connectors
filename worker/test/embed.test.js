import { describe, expect, test } from 'bun:test';
import { createFakeD1 } from './fake-d1.js';
import { ENV, NOW, URL_BASE, testCatalog, token } from './support.js';
import { handle } from '../src/index.js';
import { saveGrant } from '../src/vault.js';
import { EMBED_CSP, EMBED_PARENT_ORIGINS, embedPage } from '../src/embed.js';
import { statusOf } from '../src/connections.js';

const deps = { now: () => NOW, catalog: testCatalog(), fetch: () => Promise.reject(new Error('no network in tests')) };
const GRANT = { access: 'a', refresh: 'r', expires: NOW + 3600 };
const SELF = 'https://connectors.flisk.si';

async function get(path, { method = 'GET', headers = {}, body, env = ENV, db } = {}) {
  const init = { method, headers };
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  return handle(new Request(URL_BASE + path, init), { ...env, DB: db }, deps);
}

async function seeded() {
  const db = createFakeD1();
  await saveGrant(db, ENV, 'alice', 'fake', GRANT, NOW);
  return db;
}

describe('GET /embed: the page and its headers', () => {
  test('answers 200 HTML with the locked-down headers', async () => {
    const res = await get('/embed');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('content-security-policy')).toBe(EMBED_CSP);
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://flisk.si; font-src https://raw.githubusercontent.com; connect-src 'self'; frame-ancestors https://chat.flisk.si https://account.flisk.si https://build.flisk.si https://code.flisk.si",
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('sends no cookies and reads none', async () => {
    const res = await get('/embed', { headers: { Cookie: 'session=abc' } });
    expect(res.headers.get('set-cookie')).toBeNull();
    const html = await res.text();
    expect(html).not.toContain('document.cookie');
  });

  test('the page has no external scripts, and its only stylesheet is the Flisk Sans one', async () => {
    const html = await (await get('/embed')).text();
    expect(html).not.toMatch(/<script[^>]*\ssrc=/i);
    const rest = html.replace('<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">', '');
    expect(rest).not.toMatch(/<link[^>]*stylesheet/i);
    expect(rest).not.toMatch(/(src|href|action)\s*=\s*["']?https?:/i);
    expect(html).not.toMatch(/fetch\(\s*['"]https?:/);
  });

  test('the page script allow-lists exactly the four parent origins', async () => {
    const html = await (await get('/embed')).text();
    for (const origin of EMBED_PARENT_ORIGINS) expect(html).toContain(origin);
    expect(EMBED_PARENT_ORIGINS).toEqual([
      'https://chat.flisk.si',
      'https://account.flisk.si',
      'https://build.flisk.si',
      'https://code.flisk.si',
    ]);
    expect(html).toContain('PARENT_ORIGINS.indexOf(event.origin) === -1');
    expect(html).toContain('flisk-connections-token');
    expect(html).toContain('flisk-connect');
  });

  test('a non-GET on /embed is 405', async () => {
    expect((await get('/embed', { method: 'POST', body: {} })).status).toBe(405);
  });
});

describe('POST /embed/api/connections: the body-token route', () => {
  test('a good token in the body answers the same JSON as GET /api/connections', async () => {
    const db = await seeded();
    const t = await token();
    const widget = await get('/embed/api/connections', {
      method: 'POST',
      headers: { Origin: SELF, 'content-type': 'application/json' },
      body: { t },
      db,
    });
    expect(widget.status).toBe(200);
    expect(widget.headers.get('cache-control')).toBe('no-store');
    const api = await get('/api/connections', { headers: { Authorization: `App ${t}` }, db });
    expect(await widget.json()).toEqual(await api.json());
  });

  test('the answer lists the connector status for this login', async () => {
    const db = await seeded();
    const res = await get('/embed/api/connections', {
      method: 'POST',
      headers: { Origin: SELF },
      body: { t: await token() },
      db,
    });
    const { connections } = await res.json();
    expect(connections.find((c) => c.name === 'fake')).toMatchObject({ status: 'connected' });
  });

  test('a bad token is 401', async () => {
    const db = await seeded();
    const res = await get('/embed/api/connections', {
      method: 'POST',
      headers: { Origin: SELF },
      body: { t: 'fa1.bogus.bogus' },
      db,
    });
    expect(res.status).toBe(401);
  });

  test('a token signed with the wrong secret is 401', async () => {
    const db = await seeded();
    const forged = await token({}, 'not-the-chat-secret');
    const res = await get('/embed/api/connections', {
      method: 'POST',
      headers: { Origin: SELF },
      body: { t: forged },
      db,
    });
    expect(res.status).toBe(401);
  });

  test('a token without the read scope is 403', async () => {
    const db = await seeded();
    const res = await get('/embed/api/connections', {
      method: 'POST',
      headers: { Origin: SELF },
      body: { t: await token({ scopes: ['write'] }) },
      db,
    });
    expect(res.status).toBe(403);
  });

  test('a missing or non-string token is 401, and a non-JSON body is 400', async () => {
    const db = await seeded();
    const headers = { Origin: SELF };
    expect((await get('/embed/api/connections', { method: 'POST', headers, body: {}, db })).status).toBe(401);
    expect((await get('/embed/api/connections', { method: 'POST', headers, body: { t: 5 }, db })).status).toBe(401);
    expect((await get('/embed/api/connections', { method: 'POST', headers, body: 'not json', db })).status).toBe(400);
  });

  test('a foreign Origin is refused 403, even with a good token', async () => {
    const db = await seeded();
    const t = await token();
    for (const origin of ['https://chat.flisk.si', 'https://evil.example', 'null']) {
      const res = await get('/embed/api/connections', { method: 'POST', headers: { Origin: origin }, body: { t }, db });
      expect(res.status).toBe(403);
    }
  });

  test('a request without an Origin header is refused 403', async () => {
    const db = await seeded();
    const res = await get('/embed/api/connections', { method: 'POST', body: { t: await token() }, db });
    expect(res.status).toBe(403);
  });

  test('the token never rides in the URL: a GET or a query string gets no answer', async () => {
    const db = await seeded();
    const t = await token();
    expect((await get(`/embed/api/connections?t=${t}`, { headers: { Origin: SELF }, db })).status).toBe(405);
  });

  test('a missing VAULT_KEY is 503, never an empty-string key', async () => {
    const db = await seeded();
    const res = await get('/embed/api/connections', {
      method: 'POST',
      headers: { Origin: SELF },
      body: { t: await token() },
      db,
      env: { APP_SECRETS: ENV.APP_SECRETS },
    });
    expect(res.status).toBe(503);
  });
});

describe('the widget labels every status the server can send', () => {
  test('each status statusOf() returns has a label in the page script, and not_available has a style', () => {
    const statuses = new Set();
    for (const kind of ['oauth', 'user-key', 'platform', 'none']) {
      for (const wired of [true, false]) {
        for (const enabled of [true, false]) {
          for (const row of [undefined, { revoked_at: 1 }, { status: 'needs_reconnect' }, { status: 'ok', grant_enc: 'x' }, { status: 'pending' }]) {
            statuses.add(statusOf(kind, row, wired, enabled));
          }
        }
      }
    }
    expect(statuses.has('not_available')).toBe(true);
    const html = embedPage();
    for (const status of statuses) expect(html).toContain(`status === '${status}'`);
    expect(html).toContain('.status-not_available {');
  });
});

describe('Flisk Sans on every HTML page of this Worker', () => {
  const LINK = '<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">';
  const check = (res, html) => {
    const csp = res.headers.get('content-security-policy');
    expect(html).toContain(LINK);
    expect(html).toContain('Flisk Sans');
    expect(csp).toMatch(/style-src [^;]*https:\/\/flisk\.si/);
    expect(csp).toMatch(/font-src https:\/\/raw\.githubusercontent\.com/);
    expect(html).toMatch(/font:\s*400 \d+px(\/[\d.]+)? "Flisk Sans"/);
    expect(html).not.toMatch(/font:\s*\d+px(\/[\d.]+)? (system-ui|-apple-system)/);
  };
  test('the landing page', async () => {
    const res = await get('/');
    const html = await res.text();
    check(res, html);
    expect(html).toMatch(/Flisk Sans loads from GitHub[^<]*IP address/);
  });
  test('the embed widget', async () => {
    const res = await get('/embed');
    check(res, await res.text());
  });
});
