// The gateway's transports: the weather adapter, the generic GET transport (kind none), and the 501 when neither exists.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { appAuth, harness } from './support.js';
import { fillUrl, transportOf } from '../src/gateway.js';

const FC = 'https://api.open-meteo.com/v1/forecast';
const forecastBody = {
  current: { temperature_2m: 3, apparent_temperature: 1, weather_code: 0, wind_speed_10m: 5 },
  daily: { time: ['2026-12-01'], temperature_2m_max: [4], temperature_2m_min: [-1], precipitation_probability_max: [0], weather_code: [0] },
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('weather through the gateway', () => {
  test('a read runs the adapter and comes back wrapped as untrusted data', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return json(forecastBody);
      },
    });
    const res = await h.post(
      '/api/call',
      { connector: 'weather', action: 'forecast', args: { latitude: 50.45, longitude: 30.52, days: 1 } },
      { auth: await appAuth(['read']) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.untrusted).toBe(true);
    expect(body.result.source).toBe('weather');
    expect(body.result.data.now.sky).toBe('clear sky');
    expect(calls[0].url.startsWith(FC)).toBe(true);
  });

  test('a bad argument from the adapter is a 400, not a 502', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: async () => json(forecastBody) });
    const res = await h.post(
      '/api/call',
      { connector: 'weather', action: 'forecast', args: { latitude: 200, longitude: 0 } },
      { auth: await appAuth(['read']) },
    );
    expect(res.status).toBe(400);
  });

  test('a write on weather is not a thing: the catalog has none, so the call is 404', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: async () => json({}) });
    const res = await h.post('/api/call', { connector: 'weather', action: 'set', args: {} }, { auth: await appAuth(['write']) });
    expect(res.status).toBe(404);
  });
});

describe('the generic GET transport', () => {
  const generic = {
    service: 'probe',
    kind: 'none',
    origin: 'https://probe.example',
    auth: 'none',
    capabilities: [
      { id: 'lookup', title: 'Lookup', does: 'Looks one item up.', access: 'read', http: 'GET https://probe.example/api/items/{item}?q={q}', input: { item: 'id', q: 'text' } },
    ],
  };
  const catalog = () => createCatalog({ probe: generic });

  test('runs without an adapter, with each parameter URL-encoded and no other args sent', async () => {
    const calls = [];
    const h = harness({
      catalog: catalog(),
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return json({ ok: true });
      },
    });
    const res = await h.post(
      '/api/call',
      { connector: 'probe', action: 'lookup', args: { item: 'a/b c', q: 'x&y', extra: 'ignored' } },
      { auth: await appAuth(['read']) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).result).toEqual({ untrusted: true, source: 'probe', data: { ok: true } });
    expect(calls[0].url).toBe('https://probe.example/api/items/a%2Fb%20c?q=x%26y');
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.redirect).toBe('manual');
  });

  test('an upstream 400, 404 or 422 is passed through with the same status, so a bad caller input is not reported as a 502', async () => {
    for (const status of [400, 404, 422]) {
      const h = harness({ catalog: catalog(), fetch: async () => new Response('bad', { status }) });
      const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
      expect(res.status).toBe(status);
      expect((await res.json()).message).toBe(`upstream HTTP ${status}`);
    }
  });

  test('an upstream 400 or 422 (the caller input refused) is labelled error args, not upstream, so the caller can tell bad input from an outage', async () => {
    for (const status of [400, 422]) {
      const h = harness({ catalog: catalog(), fetch: async () => new Response('bad', { status }) });
      const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: 'args', message: `upstream HTTP ${status}` });
    }
  });

  test('an upstream 404 stays labelled upstream: it is passed through, not reclassified', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => new Response('gone', { status: 404 }) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream HTTP 404' });
  });

  test('an upstream that never answers is cut off by a timeout and answered 504 in bounded time, not a hang', async () => {
    // A stub that honours the signal the way fetch does: it never settles on its own, only when aborted.
    const neverAnswers = (url, init) =>
      new Promise((_, reject) => {
        if (init && init.signal) init.signal.addEventListener('abort', () => reject(init.signal.reason));
      });
    const h = harness({ catalog: catalog(), fetch: neverAnswers });
    const started = Date.now();
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(Date.now() - started).toBeLessThan(15000);
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream timeout' });
  }, 20000);

  test('an upstream 429 is a 429 for the caller and forwards Retry-After, not a 502 outage', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => new Response('slow', { status: 429, headers: { 'retry-after': '12' } }) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('12');
    expect((await res.json()).message).toBe('upstream HTTP 429');
  });

  test('a missing parameter is a 400 and nothing is fetched', async () => {
    const calls = [];
    const h = harness({ catalog: catalog(), fetch: async (url) => (calls.push(url), json({})) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  test('an oversized caller url is a 400 args error and nothing is fetched, not a 502 upstream outage', async () => {
    const calls = [];
    const h = harness({ catalog: catalog(), fetch: async (url) => (calls.push(url), json({})) });
    // Over the 8192-character URL limit, well under the request body cap (a 2 MB body is refused 413 before this check).
    const big = 'a'.repeat(9000);
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: big, q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('args');
    expect(calls.length).toBe(0);
  });

  test('an upstream error is a 502 with its status, and a non-JSON body is returned as text', async () => {
    const bad = harness({ catalog: catalog(), fetch: async () => new Response('x', { status: 500 }) });
    const res = await bad.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect((await res.json()).message).toBe('upstream HTTP 500');
    const text = harness({ catalog: catalog(), fetch: async () => new Response('plain words', { status: 200 }) });
    const ok = await text.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect((await ok.json()).result.data).toEqual({ text: 'plain words' });
  });

  test('an upstream body that errors while it is read is a 502 upstream with no-store, not a thrown error', async () => {
    const broken = () =>
      new ReadableStream({
        start(c) {
          setTimeout(() => c.error(new Error('reset by peer')), 50);
        },
      });
    const h = harness({ catalog: catalog(), fetch: async () => new Response(broken(), { status: 200 }) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream body unreadable' });
  });

  test('the transport is chosen only for kind none, a read, an absolute GET', () => {
    const cat = catalog();
    const desc = cat.get('probe');
    expect(transportOf(desc, desc.capabilities[0])).toBe('http');
    expect(transportOf(desc, { ...desc.capabilities[0], access: 'write' })).toBeNull();
    expect(transportOf({ ...desc, kind: 'user-key' }, desc.capabilities[0])).toBeNull();
    // maps has an adapter, so its actions never fall through to the generic GET, whatever their http says.
    expect(transportOf(createCatalog(CATALOG).get('maps'), { id: 'x', access: 'read', http: 'GET /api/x' })).toBe('adapter');
  });

  test('fillUrl reports the first missing parameter and encodes the rest', () => {
    expect(fillUrl('https://h.example/{a}/{b}', { a: 'x y' })).toEqual({ missing: 'b' });
    expect(fillUrl('https://h.example/{a}/{b}', { a: 'x y', b: 3 })).toEqual({ url: 'https://h.example/x%20y/3' });
    expect(fillUrl('https://h.example/{a}', { a: { nested: 1 } })).toEqual({ missing: 'a' });
  });

  test('a valid JSON body over the 200 000 byte cap is a 502, not a truncated {text} string with status 200', async () => {
    const rows = Array.from({ length: 30000 }, (_, i) => ({ id: i, name: `check-${i}`, ok: true }));
    const body = JSON.stringify({ checks: rows });
    expect(body.length).toBeGreaterThan(200_000);
    const h = harness({ catalog: catalog(), fetch: async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream body too large' });
  });

  test('an oversized non-JSON body is a 502 too, and the read stops at the cap instead of buffering the whole body', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(100_000).fill(97);
    const stream = new ReadableStream({
      pull(controller) {
        if (pulled >= 1000) return controller.close();
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const h = harness({ catalog: catalog(), fetch: async () => new Response(stream, { status: 200 }) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect((await res.json()).message).toBe('upstream body too large');
    expect(pulled).toBeLessThan(10);
  });

  test('a declared content-length over the cap is refused before the body is read', async () => {
    const h = harness({
      catalog: catalog(),
      fetch: async () => new Response('{"a":1}', { status: 200, headers: { 'content-length': '5000000' } }),
    });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: 'a' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect((await res.json()).message).toBe('upstream body too large');
  });

  test('a lone UTF-16 surrogate in a parameter is a 400 args error, not a 500, and nothing is fetched', async () => {
    expect(fillUrl('https://h.example/{a}', { a: '\ud800x' })).toEqual({ invalid: 'a' });
    expect(fillUrl('https://h.example/{a}', { a: 'x\udc00' })).toEqual({ invalid: 'a' });
    expect(fillUrl('https://h.example/{a}', { a: '\ud83d\ude00' })).toEqual({ url: 'https://h.example/%F0%9F%98%80' });
    const calls = [];
    const h = harness({ catalog: catalog(), fetch: async (url) => (calls.push(url), json({})) });
    const res = await h.post('/api/call', { connector: 'probe', action: 'lookup', args: { item: '1', q: '\ud800x' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'args', message: 'q is not valid text' });
    expect(calls.length).toBe(0);
  });
});

describe('ranker, a kind none read with a relative catalog path, through the gateway', () => {
  test('list_products runs the generic GET against the ranker origin and is not 501', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return json([{ slug: 'a', repo: 'o/a' }]);
      },
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'list_products', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect((await res.json()).result).toEqual({ untrusted: true, source: 'ranker', data: [{ slug: 'a', repo: 'o/a' }] });
    expect(calls[0].url).toBe('https://ranker.flisk.si/api/repos');
    expect(calls[0].init.method).toBe('GET');
  });

  test('trending fills its period parameter into the ranker URL', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json([])),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'trending', args: { period: 'weekly' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(calls[0]).toBe('https://ranker.flisk.si/api/trending?period=weekly');
  });

  test('search_products without a period uses the catalog default daily, as its input text says', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json({ n: 0, total: 880 })),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'search_products', args: { q: 'ranker' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(calls[0]).toBe('https://ranker.flisk.si/api/search?q=ranker&period=daily');
  });

  test('search_products with an explicit period keeps it', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json({ n: 1, total: 882 })),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'search_products', args: { q: 'ranker', period: 'yearly' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(calls[0]).toBe('https://ranker.flisk.si/api/search?q=ranker&period=yearly');
  });

  test('search_products with an empty period takes the catalog default daily, as withDefaults says', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json({ n: 0, total: 880 })),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'search_products', args: { q: 'invoice', period: '' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(calls).toEqual(['https://ranker.flisk.si/api/search?q=invoice&period=daily']);
  });
});

describe('ranker, a period outside the catalog list is a 400 args error, not an upstream 502', () => {
  test('trending with period hourly is refused before the fetch', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json([])),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'trending', args: { period: 'hourly' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'args', message: 'period must be one of daily, weekly, monthly, yearly' });
    expect(calls).toEqual([]);
  });

  test('search_products with an invalid period is refused before the fetch', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json({})),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'search_products', args: { q: 'crm', period: 'hourly' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test('a listed period still reaches the ranker', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), json([])),
    });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'trending', args: { period: 'yearly' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(calls).toEqual(['https://ranker.flisk.si/api/trending?period=yearly']);
  });
});

describe('the 501 when neither an adapter nor an mcpTool exists', () => {
  test('a platform connector without an adapter still answers 501', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: async () => json({}) });
    const res = await h.post('/api/call', { connector: 'host', action: 'hosts_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(501);
  });
});
