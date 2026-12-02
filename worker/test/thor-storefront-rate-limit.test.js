// thor-storefront is keyless and anonymous (ADR 0106), so a guest could send any number of reads that each reach Thor.
// It is rate limited per client IP and per app like maps and ranker (ADR 0107), with THOR_STOREFRONT_RATE_* vars.
import { describe, expect, test } from 'bun:test';
import { ENV, NOW, appAuth, harness } from './support.js';
import { createCatalog } from '../src/catalog.js';
import { createLimiter } from '../src/rate-limit.js';

const STORE = { slug: 'acme-shop', storeId: 'st_1', priceChannelId: 'pc_1', country: 'DE', currency: 'EUR' };
const reply = () =>
  new Response(JSON.stringify({ data: { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, categories: { nodes: [] } } }), {
    headers: { 'content-type': 'application/json' },
  });
const catalog = () =>
  createCatalog({
    'thor-storefront': {
      service: 'thor-storefront',
      kind: 'none',
      auth: 'none',
      origin: 'https://api.thorcommerce.io',
      capabilities: [
        {
          id: 'products_list',
          title: 'List products',
          does: 'x',
          access: 'read',
          http: 'POST /{slug}/storefront/graphql',
          graphql: true,
          input: { slug: 'x', storeId: 'x', priceChannelId: 'x', country: 'x', currency: 'x' },
        },
      ],
    },
  });
const products = { connector: 'thor-storefront', action: 'products_list', args: STORE };

describe('rate limit on the keyless thor-storefront connector (ADR 0107)', () => {
  test('the 31st products_list from one IP in one minute is 429 with retry-after; another IP is unaffected', async () => {
    const now = NOW * 1000;
    const fetch = async () => reply();
    const h = harness({ fetch, catalog: catalog(), rateLimiter: createLimiter({ now: () => now }) });
    const auth = await appAuth(['read']);
    const call = (ip) => h.post('/api/call', products, { auth, headers: { 'cf-connecting-ip': ip } });

    for (let i = 0; i < 30; i += 1) {
      expect((await call('198.51.100.7')).status).toBe(200);
    }
    const limited = await call('198.51.100.7');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate limited' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await call('198.51.100.8')).status).toBe(200);
  });

  test('the per-IP limit comes from THOR_STOREFRONT_RATE_PER_IP_PER_MIN', async () => {
    const now = NOW * 1000;
    const h = harness({ fetch: async () => reply(), catalog: catalog(), rateLimiter: createLimiter({ now: () => now }) });
    const auth = await appAuth(['read']);
    const env = { ...ENV, THOR_STOREFRONT_RATE_PER_IP_PER_MIN: '2' };
    const call = (ip) => h.post('/api/call', products, { auth, headers: { 'cf-connecting-ip': ip }, env });
    expect((await call('203.0.113.1')).status).toBe(200);
    expect((await call('203.0.113.1')).status).toBe(200);
    expect((await call('203.0.113.1')).status).toBe(429);
  });
});
