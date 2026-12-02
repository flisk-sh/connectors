// A stalled upstream never hangs the gateway: the generic GET (ranker) and the MCP path both answer 504 once their timeout passes.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appAuth, harness, NAME, NOW } from './support.js';
import { saveGrant } from '../src/vault.js';
import { createCatalog } from '../src/catalog.js';
import { ENV } from './support.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RANKER = JSON.parse(readFileSync(join(HERE, '..', '..', 'connectors', 'ranker.json'), 'utf8'));

// A fake fetch that never answers, but rejects when the request's signal aborts, as the real fetch does.
const stalled = (url, init = {}) =>
  new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal.reason));
  });

describe('upstream timeouts', () => {
  test('a never-answering ranker GET is a 504 timeout, not a hang', async () => {
    const h = harness({ catalog: createCatalog({ ranker: RANKER }), fetch: stalled });
    const res = await h.post('/api/call', { connector: 'ranker', action: 'trending', args: { period: 'weekly' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream timeout' });
  }, 20000);

  test('a never-answering MCP upstream is a 504 timeout, not a hang', async () => {
    const h = harness({ fetch: stalled });
    await saveGrant(h.db, ENV, 'alice', NAME, { access: 'access-1', refresh: 'refresh-1', expires: NOW + 3600 }, NOW);
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream timeout' });
  }, 30000);
});
