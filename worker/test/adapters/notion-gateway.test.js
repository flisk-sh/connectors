// Notion through the gateway: a page create is pending (202) and nothing reaches Notion until the person approves it; a search is wrapped as untrusted.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { saveGrant } from '../../src/vault.js';
import { NOW, ENV, appAuth, harness } from '../support.js';

const API = 'https://api.notion.com/v1';
const GRANT = { access: 'notion-access-1', refresh: 'notion-refresh-1', expires: NOW + 3600 };
const ENV_ON = { ...ENV, NOTION_ENABLED: 'true' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Answers the two Notion paths the adapter uses; records each upstream call's path and Authorization header.
function notionFetch(log) {
  return async (url, init) => {
    const path = String(url).replace(API, '');
    log.push({ path, auth: init.headers.authorization });
    if (path === '/search') return json({ results: [{ object: 'page', id: 'p1', url: 'https://www.notion.so/p1', properties: { t: { type: 'title', title: [{ plain_text: 'Plan' }] } } }] });
    if (path === '/pages') return json({ id: 'new1', url: 'https://www.notion.so/new1' });
    throw new Error(`unexpected path ${path}`);
  };
}

describe('notion through the gateway', () => {
  test('a page create is pending (202) and nothing reaches Notion until the person approves it', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    const created = await h.post(
      '/api/call',
      { connector: 'notion', action: 'create-page', args: { title: 'Build checklist', parentPageId: '1d2c3b4a00004000800001234567890a' } },
      { auth: await appAuth(['write']), env: ENV_ON },
    );
    expect(created.status).toBe(202);
    const { pending } = await created.json();
    expect(pending).toMatchObject({ connector: 'notion', action: 'create-page' });
    expect(log.length).toBe(0);

    const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: ENV_ON });
    expect(approved.status).toBe(200);
    expect(log).toEqual([{ path: '/pages', auth: `Bearer ${GRANT.access}` }]);
    expect((await approved.json()).result.data).toMatchObject({ id: 'new1', title: 'Build checklist' });
  });

  test('a create with the connector disabled is refused 503 at call time and never parked for approval', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'notion', action: 'create-page', args: { title: 'Build checklist' } }, { auth: await appAuth(['write']), env: ENV });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable', message: 'Notion is not enabled yet' });
    expect(log.length).toBe(0);
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
  });

  test('a create without the write scope is refused 403 and never sent', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'notion', action: 'create-page', args: { title: 'x' } }, { auth: await appAuth(['read']), env: ENV_ON });
    expect(res.status).toBe(403);
    expect(log.length).toBe(0);
  });

  test('a search runs the adapter with the vault token and comes back wrapped as untrusted data', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'notion', action: 'search', args: { query: 'plan' } }, { auth: await appAuth(['read']), env: ENV_ON });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result).toMatchObject({ untrusted: true, source: 'notion', data: { results: [{ id: 'p1', title: 'Plan', type: 'page' }] } });
    expect(log).toEqual([{ path: '/search', auth: `Bearer ${GRANT.access}` }]);
  });

  test('a search for plain text that contains subscription or mutation runs (Notion has no GraphQL to smuggle a mutation in)', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    for (const query of ['my subscription plan', 'mutation testing notes']) {
      const res = await h.post('/api/call', { connector: 'notion', action: 'search', args: { query } }, { auth: await appAuth(['read']), env: ENV_ON });
      expect(res.status).toBe(200);
      expect((await res.json()).result.data.results).toEqual([{ id: 'p1', type: 'page', title: 'Plan', url: 'https://www.notion.so/p1', lastEditedTime: null }]);
    }
    expect(log.map((c) => c.path)).toEqual(['/search', '/search']);
  });

  test('a search with the connector disabled fails and is never sent upstream', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'notion', action: 'search', args: { query: 'plan' } }, { auth: await appAuth(['read']), env: ENV });
    expect(res.status).toBe(503);
    expect(log.length).toBe(0);
  });

  test('a create with bad args is refused 400 at call time and never parked for approval', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: notionFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'notion', GRANT, NOW);
    const bad = [{}, { title: 42 }, { title: 'b'.repeat(201) }, { title: 'x', parentPageId: 'nope' }, { title: 'x', parentPageId: null }];
    for (const args of bad) {
      const res = await h.post('/api/call', { connector: 'notion', action: 'create-page', args }, { auth: await appAuth(['write']), env: ENV_ON });
      expect(res.status).toBe(400);
    }
    expect(log.length).toBe(0);
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
  });
});
