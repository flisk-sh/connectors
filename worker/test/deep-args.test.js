// Args nested too deep (or too large) are a 400 args answer with no-store, before any check that walks the args
// recursively. A 50,000-deep args used to throw RangeError (uncaught, HTTP 500) in mentionsMutation or canonicalJson.
import { describe, expect, test } from 'bun:test';
import { NAME, NOW, appAuth, createUpstream, harness, URL_BASE } from './support.js';
import { saveGrant } from '../src/vault.js';

const VAULT = { VAULT_KEY: 'vault-key-for-tests-0123456789' };
const GRANT = { access: 'access-1', refresh: 'refresh-1', expires: NOW + 3600 };

// The body is built as text: JSON.stringify itself would overflow the stack on a 50,000-deep value.
function rawCall(h, action, depth, auth) {
  const text = `{"connector":"${NAME}","action":"${action}","args":{"x":${'['.repeat(depth)}${']'.repeat(depth)}}}`;
  return h.send(new Request(`${URL_BASE}/api/call`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: auth }, body: text }));
}

describe('deeply nested args', () => {
  test('a read with 50,000 nested levels is 400 args (JSON, no-store), never sent upstream, even when not connected', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    const res = await rawCall(h, 'items_list', 50_000, await appAuth(['read']));
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ error: 'args' });
    expect(up.state.toolCalls.length).toBe(0);
  });

  test('a write with 15,000 nested levels on a connected grant is 400 args, not an uncaught RangeError', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await saveGrant(h.db, VAULT, 'alice', NAME, GRANT, NOW);
    const res = await rawCall(h, 'items_remove', 15_000, await appAuth(['write']));
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ error: 'args' });
  });

  test('args within the depth limit are not refused by the depth check: 10 levels on a write is a 202 pending', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await saveGrant(h.db, VAULT, 'alice', NAME, GRANT, NOW);
    const res = await rawCall(h, 'items_remove', 10, await appAuth(['write']));
    expect(res.status).toBe(202);
  });

  test('args over 64 KB (shallow) are a 400 args answer', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: { q: 'a'.repeat(70_000) } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  test('an unexpected throw inside the gateway answers a JSON 500 with no-store, not a bare runtime 500', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const real = h.deps.catalog;
    h.deps.catalog = { get: (n) => real.get(n), capability: () => { throw new Error('boom'); } };
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: 'internal' });
  });
});
