// The generic GET transport for citable, ranker and link-preview (all sibling Workers on the same zone). A Worker cannot fetch another
// Worker by its public address there (Cloudflare 1033, ADR 0111 step 5), so when the platform gives the CITABLE, RANKER
// or LINK_PREVIEW service binding, the request goes through it. Without the binding, the gateway's fetch is used, as before.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { appAuth, ENV, harness } from './support.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const CASES = [
  { connector: 'citable', action: 'check', args: { url: 'https://example.com/a' }, binding: 'CITABLE', publicUrl: 'https://citable.flisk.si/api/check?url=https%3A%2F%2Fexample.com%2Fa' },
  { connector: 'ranker', action: 'list_products', args: {}, binding: 'RANKER', publicUrl: 'https://ranker.flisk.si/api/repos' },
  { connector: 'link-preview', action: 'check', args: { url: 'https://example.com/a' }, binding: 'LINK_PREVIEW', publicUrl: 'https://link-preview.flisk.si/api/check?url=https%3A%2F%2Fexample.com%2Fa&fresh=0' },
  { connector: 'link-preview', action: 'post', args: { url: 'https://x.com/jack/status/20' }, binding: 'LINK_PREVIEW', publicUrl: 'https://link-preview.flisk.si/api/post?url=https%3A%2F%2Fx.com%2Fjack%2Fstatus%2F20' },
];

describe.each(CASES)('$connector goes through its $binding service binding when the platform gives one', ({ connector, action, args, binding, publicUrl }) => {
  test('the binding is called with the catalog URL, the public fetch is not, and the answer is 200', async () => {
    const bound = [];
    const publicCalls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (publicCalls.push(String(url)), json({ via: 'public' })),
    });
    const env = { ...ENV, [binding]: { fetch: async (url, init) => (bound.push({ url: String(url), init }), json({ via: 'binding' })) } };
    const res = await h.post('/api/call', { connector, action, args }, { auth: await appAuth(['read']), env });
    expect(res.status).toBe(200);
    expect((await res.json()).result.data).toEqual({ via: 'binding' });
    expect(publicCalls).toEqual([]);
    expect(bound).toHaveLength(1);
    expect(bound[0].url).toBe(publicUrl);
    expect(bound[0].init.method).toBe('GET');
    expect(bound[0].init.redirect).toBe('manual');
  });

  test('without the binding the gateway fetch is used, unchanged', async () => {
    const publicCalls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (publicCalls.push(String(url)), json({ via: 'public' })),
    });
    const res = await h.post('/api/call', { connector, action, args }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(publicCalls).toEqual([publicUrl]);
  });

  test('a binding that cannot be reached is a 502 upstream unreachable, never a thrown error', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: async () => json({}) });
    const env = { ...ENV, [binding]: { fetch: async () => Promise.reject(new Error('boom')) } };
    const res = await h.post('/api/call', { connector, action, args }, { auth: await appAuth(['read']), env });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream unreachable' });
  });
});
