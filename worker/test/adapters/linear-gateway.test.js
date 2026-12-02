// Linear through the gateway: a write is refused until approved, then runs once through the adapter; a read is wrapped as untrusted.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { saveGrant } from '../../src/vault.js';
import { NOW, ENV, appAuth, harness } from '../support.js';

const API = 'https://api.linear.app/graphql';
const GRANT = { access: 'linear-access-1', refresh: 'linear-refresh-1', expires: NOW + 3600 };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Answers the pinned Linear operations; records each upstream call's operation name and Authorization header.
function linearFetch(log) {
  return async (url, init) => {
    if (String(url) !== API) throw new Error(`unexpected url ${url}`);
    const body = JSON.parse(init.body);
    const op = /^(?:query|mutation) (\w+)/.exec(body.query)[1];
    log.push({ op, auth: init.headers.authorization });
    if (op === 'LinearTeams') return json({ data: { teams: { nodes: [{ id: 't1', key: 'ENG', name: 'Eng' }] } } });
    if (op === 'CreateIssue') return json({ data: { issueCreate: { success: true, issue: { identifier: 'ENG-21', title: 'Fix login', url: 'https://linear.app/x/ENG-21' } } } });
    if (op === 'GetIssue') return json({ data: { issue: { identifier: 'ENG-12', title: 'Fix login', url: 'u', description: null, priorityLabel: 'No priority', state: { name: 'Todo' }, assignee: null, team: { key: 'ENG' }, labels: { nodes: [] } } } });
    throw new Error(`unexpected operation ${op}`);
  };
}

describe('linear through the gateway', () => {
  test('a create is pending (202) and nothing reaches Linear until the person approves it', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: linearFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'linear', GRANT, NOW);
    const created = await h.post('/api/call', { connector: 'linear', action: 'create_issue', args: { title: 'Fix login' } }, { auth: await appAuth(['write']) });
    expect(created.status).toBe(202);
    const { pending } = await created.json();
    expect(pending).toMatchObject({ connector: 'linear', action: 'create_issue' });
    expect(log.length).toBe(0);

    const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']) });
    expect(approved.status).toBe(200);
    expect(log.map((c) => c.op)).toEqual(['LinearTeams', 'CreateIssue']);
    expect(log.every((c) => c.auth === `Bearer ${GRANT.access}`)).toBe(true);
    expect((await approved.json()).result.data).toMatchObject({ identifier: 'ENG-21', team: 'ENG' });
  });

  test('a create without the write scope is refused 403 and never sent', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: linearFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'linear', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'linear', action: 'create_issue', args: { title: 'x' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(403);
    expect(log.length).toBe(0);
  });

  test('a read runs the adapter with the vault token and comes back wrapped as untrusted data', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: linearFetch(log) });
    await saveGrant(h.db, ENV, 'alice', 'linear', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'linear', action: 'get_issue', args: { key: 'ENG-12' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result).toMatchObject({ untrusted: true, source: 'linear', data: { identifier: 'ENG-12', team: 'ENG' } });
    expect(log).toEqual([{ op: 'GetIssue', auth: `Bearer ${GRANT.access}` }]);
  });

  test('a write parks with a readable approval line the approver sees', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: linearFetch([]) });
    await saveGrant(h.db, ENV, 'alice', 'linear', GRANT, NOW);
    const res = await h.post('/api/call', { connector: 'linear', action: 'create_issue', args: { title: 'Fix login' } }, { auth: await appAuth(['write']) });
    expect(res.status).toBe(202);
    const { pending } = await res.json();
    expect(pending.summary).toBe('Create a Linear issue titled "Fix login" in your Linear team');
  });

  test('a bad write is refused 400 at the request, never parked for approval', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: linearFetch([]) });
    await saveGrant(h.db, ENV, 'alice', 'linear', GRANT, NOW);
    const auth = await appAuth(['write']);
    const empty = await h.post('/api/call', { connector: 'linear', action: 'create_issue', args: {} }, { auth });
    expect(empty.status).toBe(400);
    const badKey = await h.post('/api/call', { connector: 'linear', action: 'close_issue', args: { key: 'not-a-key' } }, { auth });
    expect(badKey.status).toBe(400);
  });
});
