// The two App writes (post_pr_review, post_pr_comment) post with the Flisk App's own key, so the gateway must not park them
// for a person to approve: the requester would approve their own call against any repo or installation. They run only on
// the internal review path. Through the gateway they are refused before anything is parked, and an old pending row for one
// is refused at approve time without a GitHub call.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { ENV, NOW, appAuth, harness } from '../support.js';

const GH_ENV = { ...ENV, GITHUB_APP_ID: '1', GITHUB_APP_KEY: 'not-a-real-key' };
const ARGS = { installation: 999999, repo: 'some-other-org/private-repo', number: 1, event: 'APPROVE', body: 'x' };

function ghFetch(log) {
  return async (url, init) => {
    log.push({ method: init.method, url: String(url) });
    throw new Error('GitHub must not be reached');
  };
}

const pendingRows = (h) => h.db.raw.query('SELECT id, action, status FROM pending').all();

describe('the App writes never park for a person (gateway)', () => {
  for (const [action, args] of [
    ['post_pr_review', ARGS],
    ['post_pr_comment', { installation: 999999, repo: 'some-other-org/private-repo', number: 1, body: 'x' }],
  ]) {
    test(`${action} is refused: no pending row, no GitHub call`, async () => {
      const log = [];
      const h = harness({ catalog: createCatalog(CATALOG), fetch: ghFetch(log) });
      const res = await h.post('/api/call', { connector: 'github-app', action, args }, { auth: await appAuth(['write', 'approve']), env: GH_ENV });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'internal_only' });
      expect(pendingRows(h)).toEqual([]);
      expect(log).toEqual([]);
    });
  }

  test('a row parked before the fix is refused at approve time, with no GitHub call', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: ghFetch(log) });
    const argsJson = JSON.stringify({ body: 'x', event: 'APPROVE', installation: 999999, number: 1, repo: 'some-other-org/private-repo' });
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(argsJson)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    h.db.raw
      .query("INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created, status) VALUES ('old1', 'alice', 'chat', 'github-app', 'post_pr_review', ?, ?, ?, 'waiting')")
      .run(argsJson, hash, NOW);
    const res = await h.post('/api/pending/old1/approve', {}, { auth: await appAuth(['approve']), env: GH_ENV });
    expect(res.status).toBe(403);
    expect(log).toEqual([]);
    expect(pendingRows(h)).toEqual([{ id: 'old1', action: 'post_pr_review', status: 'failed' }]);
  });
});
