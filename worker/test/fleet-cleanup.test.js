// The fleet_pods cleanup (ADR 0110, step 2): due rows are stopped on fleet as their owner, 200/404/410 delete the row,
// any other answer or a failed call keeps it, and the flag keeps the whole thing off. fetch is always stubbed.
import { afterEach, describe, expect, test } from 'bun:test';
import { createFakeD1 } from './fake-d1.js';
import { cleanFleetPods, startFleetCleanup } from '../src/fleet-cleanup.js';
import worker from '../src/index.js';
import { FLEET_KEY_ENV, fleetClaims } from './fleet-key.js';

const BASE = 'https://fleet.flisk.si';
const PAST = '2026-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';
const NOW = '2026-06-01T00:00:00.000Z';
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function freshEnv(extra = {}) {
  const d1 = createFakeD1();
  return { DB: d1, ...FLEET_KEY_ENV, ...extra };
}

function addRow(env, id, login, until) {
  env.DB.raw.query('INSERT INTO fleet_pods (id, login, url, created, until) VALUES (?, ?, NULL, ?, ?)').run(id, login, PAST, until);
}

function rows(env) {
  return env.DB.raw.query('SELECT id FROM fleet_pods ORDER BY id').all().map((r) => r.id);
}

// Answers each pod id with the status in `by` (default 200), or throws when the value is an Error. Records every call.
function stub(by = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const id = decodeURIComponent(String(url).split('/').pop());
    const status = by[id] ?? 200;
    if (status instanceof Error) throw status;
    return new Response('{}', { status });
  };
  return { fetch, calls };
}

describe('due rows are stopped on fleet', () => {
  test('each due row is DELETEd on fleet as its owner, with the service secret and no redirects', async () => {
    const env = freshEnv();
    addRow(env, 'pod-a', 'alice', PAST);
    addRow(env, 'pod-b', 'bob', PAST);
    const s = stub();
    const out = await cleanFleetPods(env, s.fetch, NOW);
    expect(out).toEqual({ due: 2, stopped: 2 });
    expect(s.calls.map((c) => [c.init.method, c.url])).toEqual([
      ['DELETE', `${BASE}/v1/pods/pod-a`],
      ['DELETE', `${BASE}/v1/pods/pod-b`],
    ]);
    expect(await fleetClaims(s.calls[0].init.headers, 'pod_stop')).toMatchObject({ login: 'alice', why: 'cleanup' });
    expect(await fleetClaims(s.calls[1].init.headers, 'pod_stop')).toMatchObject({ login: 'bob', why: 'cleanup' });
    expect(s.calls[0].init.headers['x-on-behalf-of']).toBeUndefined();
    expect(s.calls[0].init.redirect).toBe('manual');
    expect(rows(env)).toEqual([]);
  });

  test('rows not yet due are left alone and never sent to fleet', async () => {
    const env = freshEnv();
    addRow(env, 'pod-later', 'alice', FUTURE);
    const s = stub();
    expect(await cleanFleetPods(env, s.fetch, NOW)).toEqual({ due: 0, stopped: 0 });
    expect(s.calls.length).toBe(0);
    expect(rows(env)).toEqual(['pod-later']);
  });

  test('the pod id is URL-encoded, so it cannot change the route', async () => {
    const env = freshEnv();
    addRow(env, 'a/b c', 'alice', PAST);
    const s = stub();
    await cleanFleetPods(env, s.fetch, NOW);
    expect(s.calls[0].url).toBe(`${BASE}/v1/pods/a%2Fb%20c`);
  });

  test('an https FLEET_URL override is used', async () => {
    const env = freshEnv({ FLEET_URL: 'https://fleet-staging.example/' });
    addRow(env, 'pod-a', 'alice', PAST);
    const s = stub();
    await cleanFleetPods(env, s.fetch, NOW);
    expect(s.calls[0].url).toBe('https://fleet-staging.example/v1/pods/pod-a');
  });
});

describe('the answer decides whether the row stays', () => {
  test('200, 404 and 410 mark the row done', async () => {
    const env = freshEnv();
    addRow(env, 'ok', 'alice', PAST);
    addRow(env, 'gone', 'alice', PAST);
    addRow(env, 'expired', 'alice', PAST);
    const out = await cleanFleetPods(env, stub({ ok: 200, gone: 404, expired: 410 }).fetch, NOW);
    expect(out).toEqual({ due: 3, stopped: 3 });
    expect(rows(env)).toEqual([]);
  });

  test('other statuses keep the row for the next run', async () => {
    const env = freshEnv();
    const kept = { e500: 500, e503: 503, e429: 429, e400: 400, e401: 401, e403: 403, e302: 302 };
    for (const id of Object.keys(kept)) addRow(env, id, 'alice', PAST);
    const out = await cleanFleetPods(env, stub(kept).fetch, NOW);
    expect(out).toEqual({ due: 7, stopped: 0 });
    expect(rows(env)).toEqual(Object.keys(kept).sort());
  });

  test('a backlog of kept rows does not block due rows behind it', async () => {
    const env = freshEnv();
    // 25 rows sort first and fleet keeps answering 403 for all of them (more than DUE_PER_RUN).
    const by = {};
    for (let i = 0; i < 25; i++) {
      const id = `stuck-${String(i).padStart(2, '0')}`;
      addRow(env, id, 'alice', '2026-01-01T00:00:00.000Z');
      by[id] = 403;
    }
    addRow(env, 'behind', 'bob', '2026-02-01T00:00:00.000Z');
    const s = stub(by);
    expect(await cleanFleetPods(env, s.fetch, NOW)).toEqual({ due: 25, stopped: 0 });
    // The next hourly run must reach the row behind the backlog.
    const later = '2026-06-01T01:00:00.000Z';
    const out = await cleanFleetPods(env, s.fetch, later);
    expect(out.stopped).toBe(1);
    expect(s.calls.map((c) => c.url)).toContain(`${BASE}/v1/pods/behind`);
    expect(rows(env)).toEqual(Object.keys(by).sort());
  });

  test('a network failure keeps its row and does not stop the rest of the run', async () => {
    const env = freshEnv();
    addRow(env, 'boom', 'alice', PAST);
    addRow(env, 'fine', 'alice', PAST);
    const out = await cleanFleetPods(env, stub({ boom: new Error('connection reset') }).fetch, NOW);
    expect(out).toEqual({ due: 2, stopped: 1 });
    expect(rows(env)).toEqual(['boom']);
  });

  test('a missing signing key calls nothing and keeps every row', async () => {
    const env = freshEnv();
    for (const name of Object.keys(FLEET_KEY_ENV)) delete env[name];
    addRow(env, 'pod-a', 'alice', PAST);
    const s = stub();
    expect(await cleanFleetPods(env, s.fetch, NOW)).toEqual({ due: 0, stopped: 0 });
    expect(s.calls.length).toBe(0);
    expect(rows(env)).toEqual(['pod-a']);
  });
});

describe('startFleetCleanup(): the hourly run, started by a request', () => {
  const HOUR = 3_600_000;
  const T = Date.parse(NOW);
  const ctxWith = () => {
    const pending = [];
    return { pending, waitUntil: (p) => pending.push(p) };
  };

  test('off unless the flag is exactly "1": fleet is not called and nothing is queued', () => {
    for (const v of [undefined, '0', 'true', 'yes', '']) {
      const env = freshEnv({ FLEET_CLEANUP_ENABLED: v });
      addRow(env, 'pod-a', 'alice', PAST);
      const s = stub();
      const ctx = ctxWith();
      expect(startFleetCleanup(env, ctx, s.fetch, T, { hour: -1 })).toBe(false);
      expect(ctx.pending.length).toBe(0);
      expect(s.calls.length).toBe(0);
      expect(rows(env)).toEqual(['pod-a']);
    }
  });

  test('flag on runs the cleanup inside waitUntil, once an hour', async () => {
    const env = freshEnv({ FLEET_CLEANUP_ENABLED: '1' });
    addRow(env, 'pod-a', 'alice', PAST);
    addRow(env, 'pod-b', 'alice', FUTURE);
    const s = stub();
    const ctx = ctxWith();
    const last = { hour: -1 };
    expect(startFleetCleanup(env, ctx, s.fetch, T, last)).toBe(true);
    expect(startFleetCleanup(env, ctx, s.fetch, T + HOUR - 1, last)).toBe(false);
    expect(ctx.pending.length).toBe(1);
    await Promise.all(ctx.pending);
    expect(s.calls.map((c) => c.url)).toEqual([`${BASE}/v1/pods/pod-a`]);
    expect(rows(env)).toEqual(['pod-b']);
    expect(startFleetCleanup(env, ctx, s.fetch, T + HOUR, last)).toBe(true);
    await Promise.all(ctx.pending);
  });

  test('the Worker starts it on a request, and the answer does not depend on it', async () => {
    const env = freshEnv({ FLEET_CLEANUP_ENABLED: '1' });
    addRow(env, 'pod-a', 'alice', PAST);
    const s = stub();
    globalThis.fetch = s.fetch;
    const ctx = ctxWith();
    const res = await worker.fetch(new Request('https://connectors.flisk.si/embed'), env, ctx);
    expect(res.status).toBe(200);
    // The cleanup, and the GitHub id fill when this is the hour's first request of the test run.
    expect(ctx.pending.length).toBeGreaterThanOrEqual(1);
    await Promise.all(ctx.pending);
    expect(rows(env)).toEqual([]);
    expect(worker.scheduled).toBeUndefined();
  });

  test('a call without a context still answers', async () => {
    const res = await worker.fetch(new Request('https://connectors.flisk.si/embed'), freshEnv({ FLEET_CLEANUP_ENABLED: '1' }));
    expect(res.status).toBe(200);
  });
});

describe('a stalled fleet cannot stall the hourly run', () => {
  test('each stop carries a timeout signal', async () => {
    const env = freshEnv();
    addRow(env, 'pod-a', 'alice', PAST);
    const s = stub();
    await cleanFleetPods(env, s.fetch, NOW);
    expect(s.calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  test('a timed-out stop keeps the row and moves on to the next one', async () => {
    const env = freshEnv();
    addRow(env, 'slow', 'alice', PAST);
    addRow(env, 'fast', 'bob', PAST);
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const s = stub({ slow: timeout });
    const out = await cleanFleetPods(env, s.fetch, NOW);
    expect(out).toEqual({ due: 2, stopped: 1 });
    expect(rows(env)).toEqual(['slow']);
  });
});
