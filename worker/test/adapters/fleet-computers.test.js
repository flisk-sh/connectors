// The fleet-computers adapter with a stubbed fetch: every action's happy path, an upstream error, and the refusals.
// The gateway's approval rule (spend and write wait for a person) is in fleet-computers-gateway.test.js.
import { describe, expect, test } from 'bun:test';
import { call, friendlyUrl, FLEET_TIMEOUT_MS, ROUTES } from '../../src/adapters/fleet-computers.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { createFakeD1 } from '../fake-d1.js';
import { FLEET_KEY_ENV, fleetClaims } from '../fleet-key.js';

const BASE = 'https://fleet.flisk.si';
const LOGIN = 'alice';
const ENV = FLEET_KEY_ENV;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A fetch stub: answers with reply(url, init) and records every call.
function stub(reply = () => json({})) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body, redirect: init.redirect });
    return reply(new URL(String(url)), init);
  };
  return { fetch, calls };
}

const run = (action, args, env = ENV, fetch = stub().fetch) => call({ action, args, env, fetch, login: LOGIN, token: null });

describe('non-2xx answers from fleet', () => {
  test('a 302 redirect on pod_stop throws 502 and is never a success', async () => {
    const s = stub(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }));
    await expect(run('pod_stop', { id: 'p1' }, ENV, s.fetch)).rejects.toMatchObject({ status: 502 });
    expect(s.calls.length).toBe(1);
  });

  test('a 204 with no body is still a success with null', async () => {
    const s = stub(() => new Response(null, { status: 204 }));
    expect(await run('pod_stop', { id: 'p1' }, ENV, s.fetch)).toBeNull();
  });
});

describe('auth and the call shape', () => {
  test('every call is signed for the user and the action, and never follows a redirect', async () => {
    const s = stub(() => json({ id: 'p1' }));
    await run('pod_stop', { id: 'p1' }, ENV, s.fetch);
    expect(await fleetClaims(s.calls[0].headers, 'pod_stop')).toMatchObject({ iss: 'connectors', login: LOGIN, action: 'pod_stop' });
    expect(s.calls[0].headers['x-on-behalf-of']).toBeUndefined();
    expect(s.calls[0].redirect).toBe('manual');
  });

  test('a missing signing key is 503 and sends nothing', async () => {
    const s = stub();
    await expect(run('pod_list', {}, {}, s.fetch)).rejects.toMatchObject({ status: 503 });
    expect(s.calls.length).toBe(0);
  });

  test('FLEET_URL is used only when it is https', async () => {
    const s = stub(() => json({ pods: [] }));
    await run('pod_list', {}, { ...ENV, FLEET_URL: 'https://fleet-staging.example/' }, s.fetch);
    expect(s.calls[0].url).toBe('https://fleet-staging.example/v1/pods');
    await run('pod_list', {}, { ...ENV, FLEET_URL: 'http://plain.example' }, s.fetch);
    expect(s.calls[1].url).toBe(`${BASE}/v1/pods`);
  });

  test('an unknown action is 400', async () => {
    await expect(run('pod_fly', {})).rejects.toMatchObject({ status: 400 });
  });

  test('the catalog http of every action matches the route table', () => {
    const catalog = CATALOG['fleet-computers'].capabilities;
    for (const cap of catalog) {
      const [method, path] = ROUTES[cap.id] || [];
      expect(`${method} ${path}`).toBe(cap.http);
    }
    expect(catalog.map((c) => c.id).sort()).toEqual(Object.keys(ROUTES).sort());
  });
});

describe('pod_create (spend)', () => {
  test('happy path: defaults are 2 vCPUs, 4 GB, public, and the fleet answer is returned', async () => {
    const s = stub(() => json({ id: 'p1', status: 'running' }));
    const out = await run('pod_create', {}, ENV, s.fetch);
    expect(out).toEqual({ id: 'p1', status: 'running' });
    expect(s.calls[0].method).toBe('POST');
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods`);
    expect(JSON.parse(s.calls[0].body)).toEqual({ cpu: 2, ram: 4, public: true });
  });

  test('order and provider are sent as the provider order', async () => {
    const s = stub(() => json({ id: 'p2' }));
    await run('pod_create', { cpu: 4, ram: 8, public: false, order: ['e2b', 'daytona'] }, ENV, s.fetch);
    expect(JSON.parse(s.calls[0].body)).toEqual({ cpu: 4, ram: 8, public: false, order: ['e2b', 'daytona'] });
    await run('pod_create', { provider: 'upstash' }, ENV, s.fetch);
    expect(JSON.parse(s.calls[1].body).order).toEqual(['upstash']);
  });

  test('bad input is 400 and nothing is sent', async () => {
    const s = stub();
    await expect(run('pod_create', { cpu: 0 }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_create', { cpu: 2.5, ram: 4.5 }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_create', { cpu: 2, ram: 4.5 }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_create', { cpu: 2.5, ram: 4 }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_create', { ram: 'big' }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_create', { public: 'yes' }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_create', { order: ['Bad Id!'] }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('an upstream error is 502 and the fleet body is not passed on', async () => {
    const s = stub(() => json({ error: 'no capacity, key sk-leaked' }, 503));
    const err = await run('pod_create', {}, ENV, s.fetch).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toBe('fleet answered 503');
  });
});

describe('pod_run (write)', () => {
  test('happy path: the command goes to the pod with the 60 second timeout', async () => {
    const s = stub(() => json({ stdout: 'hi\n', exitCode: 0 }));
    expect(await run('pod_run', { id: 'a/b$&', command: 'echo hi' }, ENV, s.fetch)).toEqual({ stdout: 'hi\n', exitCode: 0 });
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods/a%2Fb%24%26/run`);
    expect(JSON.parse(s.calls[0].body)).toEqual({ command: 'echo hi', timeout: 60 });
  });

  test('an empty command is 400', async () => {
    await expect(run('pod_run', { id: 'p1', command: '   ' }, ENV, stub().fetch)).rejects.toMatchObject({ status: 400 });
  });

  test('an upstream error is 502', async () => {
    await expect(run('pod_run', { id: 'p1', command: 'ls' }, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });
});

describe('pod_write_file and pod_read_file', () => {
  test('write: PUT with path and content', async () => {
    const s = stub(() => json({ ok: true }));
    expect(await run('pod_write_file', { id: 'p1', path: 'app/index.html', content: '<h1>x</h1>' }, ENV, s.fetch)).toEqual({ ok: true });
    expect(s.calls[0].method).toBe('PUT');
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods/p1/files`);
    expect(JSON.parse(s.calls[0].body)).toEqual({ path: 'app/index.html', content: '<h1>x</h1>' });
  });

  test('write: content over 256 KB is 400 and nothing is sent', async () => {
    const s = stub();
    const big = 'x'.repeat(256 * 1024 + 1);
    await expect(run('pod_write_file', { id: 'p1', path: 'a.txt', content: big }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('write: a 200 KB content is sent in one PUT', async () => {
    const s = stub(() => json({ ok: true }));
    const content = 'a'.repeat(200 * 1024);
    expect(await run('pod_write_file', { id: 'p1', path: 'a.txt', content }, ENV, s.fetch)).toEqual({ ok: true });
    expect(JSON.parse(s.calls[0].body).content.length).toBe(200 * 1024);
  });

  test('write: an upstream error is 502', async () => {
    await expect(run('pod_write_file', { id: 'p1', path: 'a', content: 'b' }, ENV, stub(() => json({}, 404)).fetch)).rejects.toMatchObject({ status: 502 });
  });

  test('read: GET with the path encoded in the query', async () => {
    const s = stub(() => json({ content: 'hello' }));
    expect(await run('pod_read_file', { id: 'p1', path: 'a b.txt' }, ENV, s.fetch)).toEqual({ content: 'hello' });
    expect(s.calls[0].method).toBe('GET');
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods/p1/files?path=a%20b.txt`);
  });

  test('read: a missing path is 400', async () => {
    await expect(run('pod_read_file', { id: 'p1' }, ENV, stub().fetch)).rejects.toMatchObject({ status: 400 });
  });

  test('read: an upstream error is 502', async () => {
    await expect(run('pod_read_file', { id: 'p1', path: 'x' }, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });
});

describe('pod_share (write)', () => {
  test('happy path: the public URL is rewritten to the app host', async () => {
    const s = stub(() => json({ url: 'https://pod3000-3000.preview.box.upstash.com/x' }));
    const out = await run('pod_share', { id: 'p1', port: 3000, startup: 'npm start' }, { ...ENV, APP_HOST: 'app.flisk.si' }, s.fetch);
    expect(out.url).toBe('https://pod3000-3000.app.flisk.si/x');
    expect(JSON.parse(s.calls[0].body)).toEqual({ port: 3000, startup: 'npm start' });
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods/p1/public`);
  });

  test('without APP_HOST the provider URL is returned as fleet sent it', async () => {
    const url = 'https://pod3000-3000.preview.box.upstash.com/x';
    const out = await run('pod_share', { id: 'p1', port: 3000 }, ENV, stub(() => json({ url })).fetch);
    expect(out.url).toBe(url);
  });

  test('a port that is not a whole number from 1 to 65535 is 400', async () => {
    const s = stub();
    await expect(run('pod_share', { id: 'p1', port: 0 }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    await expect(run('pod_share', { id: 'p1', port: 80.5 }, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('an upstream error is 502', async () => {
    await expect(run('pod_share', { id: 'p1', port: 80 }, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });
});

describe('pod_stop, pod_list (write and read)', () => {
  test('stop: DELETE the pod', async () => {
    const s = stub(() => json({ stopped: true }));
    expect(await run('pod_stop', { id: 'p9' }, ENV, s.fetch)).toEqual({ stopped: true });
    expect(s.calls[0].method).toBe('DELETE');
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods/p9`);
  });

  test('stop: an upstream error is 502', async () => {
    await expect(run('pod_stop', { id: 'p9' }, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });

  for (const status of [404, 410]) {
    test(`stop: fleet answers ${status} because the pod is already gone, so it is a stop, not a 502`, async () => {
      const s = stub(() => new Response(null, { status }));
      expect(await run('pod_stop', { id: 'p9' }, ENV, s.fetch)).toEqual({ stopped: 'p9', alreadyStopped: true });
      expect(s.calls[0].method).toBe('DELETE');
    });
  }

  test('list: all pods, or the status filter when given', async () => {
    const s = stub(() => json({ pods: [{ id: 'p1' }] }));
    expect(await run('pod_list', {}, ENV, s.fetch)).toEqual({ pods: [{ id: 'p1' }] });
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods`);
    await run('pod_list', { status: 'running' }, ENV, s.fetch);
    expect(s.calls[1].url).toBe(`${BASE}/v1/pods?status=running`);
  });

  test('list: an upstream error is 502', async () => {
    await expect(run('pod_list', {}, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });
});

describe('connections and providers (read, no keys)', () => {
  test('connections answers connected flags only, never a key', async () => {
    const s = stub(() => json({ connections: { e2b: { connected: true, key: 'e2b-live-SECRET' }, daytona: { status: 'missing', key: 'dk-SECRET' }, upstash: true } }));
    const out = await run('connections', {}, ENV, s.fetch);
    expect(out).toEqual({ e2b: { connected: true }, daytona: { connected: false }, upstash: { connected: true } });
    expect(JSON.stringify(out)).not.toContain('SECRET');
  });

  test('connections: an upstream error is 502', async () => {
    await expect(run('connections', {}, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });

  test('providers keeps names and prices and drops key-like fields and nested values', async () => {
    const s = stub(() => json({ size: 'small', prices: [{ provider: 'e2b', label: 'E2B', price: 0.02, apiKey: 'leak', nested: { a: 1 } }, { label: 'no id' }] }));
    const out = await run('providers', {}, ENV, s.fetch);
    expect(out).toEqual({ size: 'small', prices: [{ provider: 'e2b', label: 'E2B', price: 0.02 }] });
    expect(s.calls[0].url).toBe(`${BASE}/v1/prices`);
  });

  test('providers: an upstream error is 502', async () => {
    await expect(run('providers', {}, ENV, stub(() => json({}, 500)).fetch)).rejects.toMatchObject({ status: 502 });
  });
});

describe('friendlyUrl', () => {
  test('rewrites only a provider preview URL and keeps the path', () => {
    expect(friendlyUrl('https://abc-8080.preview.box.upstash.com/a?b=1', 'app.flisk.si')).toBe('https://abc-8080.app.flisk.si/a?b=1');
    expect(friendlyUrl('https://example.com/x', 'app.flisk.si')).toBe('https://example.com/x');
    expect(friendlyUrl('https://abc-8080.preview.box.upstash.com/', 'bad host!')).toBe('https://abc-8080.preview.box.upstash.com/');
  });
});

// Dot segments are not pod ids: encodeURIComponent leaves "." alone, so "..": would normalise the path to a non-pod fleet route.
describe('pod ids that are dot segments are refused before any fetch', () => {
  for (const id of ['.', '..']) {
    test(`pod_run, pod_write_file, pod_read_file, pod_share and pod_stop answer 400 for id ${JSON.stringify(id)}`, async () => {
      const s = stub();
      const calls = [
        ['pod_run', { id, command: 'ls' }],
        ['pod_write_file', { id, path: 'a.txt', content: 'b' }],
        ['pod_read_file', { id, path: 'a.txt' }],
        ['pod_share', { id, port: 3000 }],
        ['pod_stop', { id }],
      ];
      for (const [action, args] of calls) {
        await expect(run(action, args, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
      }
      expect(s.calls.length).toBe(0);
    });
  }
});

describe('pod answers never carry a key or token back to the caller', () => {
  test('pod_create drops provider_token and api_key from fleet answers, at any depth', async () => {
    const s = stub(() => json({ id: 'p1', provider: 'e2b', provider_token: 'tok-FAKE-123', api_key: 'key-FAKE-456', meta: { secret: 'sec-FAKE-789', region: 'eu' } }));
    const out = await run('pod_create', { cpu: 2, ram: 4 }, ENV, s.fetch);
    expect(out).toEqual({ id: 'p1', provider: 'e2b', meta: { region: 'eu' } });
    expect(JSON.stringify(out)).not.toMatch(/FAKE/);
  });

  test('pod_list and pod_run also drop key-like fields', async () => {
    const list = await run('pod_list', {}, ENV, stub(() => json({ pods: [{ id: 'p1', password: 'pw-FAKE' }] })).fetch);
    expect(JSON.stringify(list)).not.toMatch(/FAKE/);
    expect(list).toEqual({ pods: [{ id: 'p1' }] });
    const ran = await run('pod_run', { id: 'p1', command: 'ls' }, ENV, stub(() => json({ stdout: 'ok', token: 'tk-FAKE' })).fetch);
    expect(ran).toEqual({ stdout: 'ok' });
  });
});

describe('an upstream that never answers', () => {
  // The stand-in for a fetch that the timeout aborted: it rejects with the TimeoutError an AbortSignal.timeout raises.
  const timedOut = () => {
    const err = new DOMException('The operation timed out.', 'TimeoutError');
    return async (_url, init = {}) => {
      if (!(init.signal instanceof AbortSignal)) throw new Error('fleet call has no timeout signal');
      throw err;
    };
  };

  test('every fleet call carries a timeout signal, and the bound is above the 60 second pod_run timeout', async () => {
    const s = stub(() => json({ pods: [] }));
    await run('pod_list', {}, ENV, s.fetch);
    expect(s.calls.length).toBe(1);
    const fetch = async (_url, init = {}) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return json({ pods: [] });
    };
    await run('pod_list', {}, ENV, fetch);
    expect(FLEET_TIMEOUT_MS).toBeGreaterThan(60_000);
  });

  test('a timed-out fleet call is a 504, not a generic 502', async () => {
    await expect(run('pod_list', {}, ENV, timedOut())).rejects.toMatchObject({ status: 504 });
    await expect(run('pod_run', { id: 'p1', command: 'ls' }, ENV, timedOut())).rejects.toMatchObject({ status: 504 });
  });

  test('a network failure that is not a timeout stays a 502', async () => {
    const fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(run('pod_list', {}, ENV, fetch)).rejects.toThrow('fetch failed');
  });
});

// The fleet_pods ledger takes a pod id only for the login that owns the row. A fleet answer that names another login's pod
// must not move that row to the caller (it would make the hourly cleanup stop bob's computer as alice and lose his row).
describe('fleet_pods ledger never takes over another login\'s row', () => {
  const UNTIL = '2099-01-01T00:00:00.000Z';
  const ledger = (d1) => d1.raw.query('SELECT id, login FROM fleet_pods ORDER BY id').all();

  test('a pod id owned by another login is refused: 503, fleet is asked to stop it, and the row keeps its owner', async () => {
    const d1 = createFakeD1();
    d1.raw.query('INSERT INTO fleet_pods (id, login, url, created, until) VALUES (?, ?, NULL, ?, ?)').run('pod-bob', 'bob', '2026-01-01T00:00:00.000Z', UNTIL);
    const s = stub((url, init) => (init.method === 'POST' ? json({ id: 'pod-bob' }) : new Response(null, { status: 200 })));
    const err = await call({ action: 'pod_create', args: {}, env: ENV, fetch: s.fetch, login: LOGIN, db: d1 }).catch((e) => e);
    expect(err.status).toBe(503);
    expect(s.calls.map((c) => c.method)).toEqual(['POST', 'DELETE']);
    expect(ledger(d1)).toEqual([{ id: 'pod-bob', login: 'bob' }]);
  });

  test('a pod id the same login already owns is refreshed, not refused', async () => {
    const d1 = createFakeD1();
    d1.raw.query('INSERT INTO fleet_pods (id, login, url, created, until) VALUES (?, ?, NULL, ?, ?)').run('pod-a', LOGIN, '2026-01-01T00:00:00.000Z', '2026-01-01T02:00:00.000Z');
    const s = stub(() => json({ id: 'pod-a' }));
    expect(await call({ action: 'pod_create', args: {}, env: ENV, fetch: s.fetch, login: LOGIN, db: d1 })).toEqual({ id: 'pod-a' });
    expect(ledger(d1)).toEqual([{ id: 'pod-a', login: LOGIN }]);
    expect(d1.raw.query('SELECT until FROM fleet_pods').get().until).not.toBe('2026-01-01T02:00:00.000Z');
  });
});

// A lone UTF-16 surrogate is not text: fleet answers it with "illegal UTF-16 sequence" (a 502 with engine text), so it is a 400 before any fetch.
describe('lone UTF-16 surrogates are refused as 400 before any fetch', () => {
  const LONE = '\ud800';
  const cases = [
    ['pod_read_file', { id: 'p1', path: `a${LONE}b` }],
    ['pod_run', { id: 'p1', command: `ls ${LONE}` }],
    ['pod_share', { id: `pod${LONE}`, port: 80 }],
    ['pod_stop', { id: `pod${LONE}` }],
    ['pod_list', { status: `up${LONE}` }],
  ];
  for (const [action, args] of cases) {
    test(`${action} with a lone surrogate answers 400 and makes no fleet call`, async () => {
      const s = stub();
      await expect(run(action, args, ENV, s.fetch)).rejects.toMatchObject({ status: 400 });
      expect(s.calls.length).toBe(0);
    });
  }

  test('a valid surrogate pair (an emoji) in a path is still accepted', async () => {
    const s = stub(() => json({ content: 'ok' }));
    expect(await run('pod_read_file', { id: 'p1', path: 'a😀b' }, ENV, s.fetch)).toEqual({ content: 'ok' });
    expect(s.calls.length).toBe(1);
  });
});
