// The GitHub App's review-bot reads and its two writes are internal (ADR 0102): the gateway refuses every one of them for a
// caller (403 internal_only for the writes, 501 for the reads), so describe and the connections line must not advertise any
// of them as live actions.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { publicCapabilities, createCatalog } from '../../src/catalog.js';
import { DESC, appAuth, createUpstream, harness } from '../support.js';

const GITHUB_APP = JSON.parse(readFileSync(new URL('../../../connectors/github-app.json', import.meta.url), 'utf8'));

describe('github-app public actions', () => {
  test('the two review-bot reads are marked internal in the catalog', () => {
    const reads = GITHUB_APP.capabilities.filter((c) => c.access === 'read');
    expect(reads.map((c) => c.id)).toEqual(['get_pr_diff', 'get_collaborator_permission']);
    expect(reads.every((c) => c.internal === true)).toBe(true);
  });

  test('the two writes are marked internal in the catalog, like the reads', () => {
    const writes = GITHUB_APP.capabilities.filter((c) => c.access === 'write');
    expect(writes.map((c) => c.id)).toEqual(['post_pr_review', 'post_pr_comment']);
    expect(writes.every((c) => c.internal === true)).toBe(true);
  });

  test('publicCapabilities drops every internal action, so no caller sees a refused write', () => {
    expect(publicCapabilities(GITHUB_APP)).toEqual([]);
  });

  test('describe over the gateway lists only the public actions', async () => {
    const h = harness({ catalog: createCatalog({ 'github-app': GITHUB_APP }), fetch: createUpstream().fetch });
    const auth = await appAuth(['read']);
    const desc = await (await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'describe', arguments: { connector: 'github-app' } } }, { auth })).json();
    const described = JSON.parse(desc.result.content[0].text);
    expect(described.actions).toEqual([]);
  });

  test('the connections line counts only public actions', async () => {
    const { listConnections } = await import('../../src/connections.js');
    const rows = await listConnections({ prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) }, 'alice', createCatalog({ 'github-app': GITHUB_APP }));
    expect(rows.find((r) => r.name === 'github-app').actions).toBe(0);
  });
});

describe('github-app write docs match the gateway rule', () => {
  const WRITES = GITHUB_APP.capabilities.filter((c) => c.access === 'write');

  test('the two writes say they are internal, called only by the review pipeline, and that it is not built yet', () => {
    expect(WRITES.map((c) => c.id)).toEqual(['post_pr_review', 'post_pr_comment']);
    for (const c of WRITES) {
      expect(c.does).toMatch(/internal only/i);
      expect(c.does).toMatch(/review pipeline/i);
      expect(c.does).toMatch(/not built yet/i);
      expect(c.does).not.toMatch(/person approves|approved first|after approval/i);
    }
  });

  test('the adapter header does not say the writes wait for a person to approve them', () => {
    const src = readFileSync(new URL('../../src/adapters/github-app.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/only after a person approves/i);
    expect(src).toMatch(/internal only/i);
    expect(src).toMatch(/review pipeline/i);
  });
});
