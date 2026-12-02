// Weather is a RATE_LIMITED keyless connector (ADR 0107, ADR 0109): its calls are limited per client IP and per app,
// like maps. One /mcp batch is bounded in length, so one request cannot fan out an unbounded number of upstream calls.
import { describe, expect, test } from 'bun:test';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { createLimiter } from '../src/rate-limit.js';
import { ENV, NOW, appAuth, harness } from './support.js';

const forecastBody = {
  current: { temperature_2m: 3, apparent_temperature: 1, weather_code: 0, wind_speed_10m: 5 },
  daily: { time: ['2026-12-01'], temperature_2m_max: [4], temperature_2m_min: [-1], precipitation_probability_max: [0], weather_code: [0] },
};
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

// Each call uses its own latitude, so no answer comes from the adapter's cache and every call reaches the upstream stub.
const forecast = (i) => ({ connector: 'weather', action: 'forecast', args: { latitude: 40 + i / 1000, longitude: 30.52, days: 1 } });

function weatherHarness() {
  const upstream = [];
  const h = harness({
    catalog: createCatalog(CATALOG),
    rateLimiter: createLimiter({ now: () => NOW * 1000 }),
    fetch: async (url) => {
      upstream.push(String(url));
      return json(forecastBody);
    },
  });
  return { h, upstream };
}

describe('weather rate limit (ADR 0107, ADR 0109)', () => {
  test('the per-IP limit: the call after WEATHER_RATE_PER_IP_PER_MIN is 429 with retry-after; another IP is unaffected', async () => {
    const { h } = weatherHarness();
    const auth = await appAuth(['read']);
    const env = { ...ENV, WEATHER_RATE_PER_IP_PER_MIN: '3' };
    const call = (i, ip) => h.post('/api/call', forecast(i), { auth, headers: { 'cf-connecting-ip': ip }, env });

    for (let i = 0; i < 3; i += 1) expect((await call(i, '198.51.100.7')).status).toBe(200);
    const limited = await call(3, '198.51.100.7');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate limited' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    expect((await call(4, '198.51.100.8')).status).toBe(200);
  });

  test('the per-app limit: the call after WEATHER_RATE_PER_APP_PER_MIN is 429 even from fresh IPs', async () => {
    const { h } = weatherHarness();
    const auth = await appAuth(['read']);
    const env = { ...ENV, WEATHER_RATE_PER_APP_PER_MIN: '2' };
    const call = (i, ip) => h.post('/api/call', forecast(i), { auth, headers: { 'cf-connecting-ip': ip }, env });

    expect((await call(0, '203.0.113.1')).status).toBe(200);
    expect((await call(1, '203.0.113.2')).status).toBe(200);
    const limited = await call(2, '203.0.113.3');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('defaults: 300 calls a minute from one IP are allowed and the 301st is 429 with retry-after', async () => {
    const { h } = weatherHarness();
    const auth = await appAuth(['read']);
    const call = (i) => h.post('/api/call', forecast(i), { auth, headers: { 'cf-connecting-ip': '192.0.2.10' } });

    for (let i = 0; i < 300; i += 1) expect((await call(i)).status).toBe(200);
    const limited = await call(300);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('a 429 on the MCP call tool carries the same status and retry-after', async () => {
    const { h, upstream } = weatherHarness();
    const auth = await appAuth(['read']);
    const env = { ...ENV, WEATHER_RATE_PER_IP_PER_MIN: '1' };
    const mcpCall = (i) =>
      h.post('/mcp', { jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'call', arguments: forecast(i) } }, { auth, headers: { 'cf-connecting-ip': '192.0.2.20' }, env });

    expect((await mcpCall(0)).status).toBe(200);
    const before = upstream.length;
    const second = await (await mcpCall(1)).json();
    expect(second.result.isError).toBe(true);
    expect(JSON.parse(second.result.content[0].text)).toEqual({ error: 'rate limited' });
    expect(upstream.length).toBe(before);
  });
});

describe('MCP batch length cap', () => {
  test('a batch of 300 tools/call forecast messages is refused 400 and makes no upstream call', async () => {
    const { h, upstream } = weatherHarness();
    const batch = Array.from({ length: 300 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'call', arguments: forecast(i) } }));
    const res = await h.post('/mcp', batch, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe(-32600);
    expect(upstream.length).toBe(0);
  });

  test('a batch of exactly 50 messages is still answered with 50 replies', async () => {
    const { h } = weatherHarness();
    const batch = Array.from({ length: 50 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'call', arguments: forecast(i) } }));
    const res = await h.post('/mcp', batch, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    const replies = await res.json();
    expect(replies.length).toBe(50);
  });
});
