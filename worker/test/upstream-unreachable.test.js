// An upstream the Worker cannot reach (the fetch itself rejects, e.g. a socket reset) is a 502 upstream answer, never a thrown error (a 500).
import { describe, expect, test } from 'bun:test';
import { runTool } from '../src/upstream.js';
import { DESC, NAME, NOW, appAuth, createUpstream, harness } from './support.js';
import { saveGrant } from '../src/vault.js';

const MCP_DESC = { mcp: DESC.mcp };
const RESET = () => Promise.reject(new TypeError('socket reset'));
// A stubbed upstream whose MCP tools/call fails at the network level; every other request behaves as usual.
function resetOnCall() {
  const up = createUpstream();
  const fetch = (url, init) => {
    if (String(url) === DESC.mcp && JSON.parse(init.body).method === 'tools/call') return RESET();
    return up.fetch(url, init);
  };
  return { up, fetch };
}
async function seeded(h) {
  await saveGrant(h.db, { VAULT_KEY: 'vault-key-for-tests-0123456789' }, 'alice', NAME, { access: 'access-1', refresh: 'refresh-1', expires: NOW + 3600 }, NOW);
}

describe('an unreachable MCP upstream is a 502 from runTool', () => {
  test('a fetch that rejects on initialize answers 502 upstream unreachable', async () => {
    const out = await runTool(MCP_DESC, RESET, 'tok', 'list', {}, { timeoutMs: 5000 });
    expect(out).toEqual({ status: 502, error: 'upstream unreachable' });
  });

  test('a fetch that rejects on tools/call answers 502 upstream unreachable', async () => {
    const { fetch } = resetOnCall();
    const out = await runTool(MCP_DESC, fetch, 'tok', 'list', {}, { timeoutMs: 5000 });
    expect(out).toEqual({ status: 502, error: 'upstream unreachable' });
  });
});

describe('an unreachable MCP upstream on a call is a 502 answer, not a 500', () => {
  test('POST /api/call for a read answers 502 upstream unreachable', async () => {
    const { fetch } = resetOnCall();
    const h = harness({ fetch });
    await seeded(h);
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream unreachable' });
  });

  test('approving a parked write whose upstream is unreachable answers 502 and marks the row failed', async () => {
    const { fetch } = resetOnCall();
    const h = harness({ fetch });
    await seeded(h);
    const created = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: await appAuth(['write']) },
    );
    expect(created.status).toBe(202);
    const { pending } = await created.json();
    const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']) });
    expect(approved.status).toBe(502);
    expect(await approved.json()).toEqual({ error: 'upstream', message: 'upstream unreachable' });
    const row = await h.db.prepare('SELECT status FROM pending WHERE id = ?').bind(pending.id).first();
    expect(row.status).toBe('failed');
  });
});
