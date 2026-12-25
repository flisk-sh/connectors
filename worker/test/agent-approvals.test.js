// ADR 0128, step d (connectors side): waiting changes for account, the list of agents, disconnect.
import { describe, expect, test } from 'bun:test';
import { ENV, NAME, NOW, SECRETS, createUpstream, harness, token } from './support.js';
import { sha256b64 } from '../src/agents.js';
import { saveGrant } from '../src/vault.js';

const ON = { ...ENV, AGENTS_ENABLED: '1' };
const acct = async (scopes, login = 'alice') => `App ${await token({ app: 'account', scopes, login }, SECRETS.account)}`;
const chat = async (scopes) => `App ${await token({ app: 'chat', scopes })}`;

async function agent(h, id = 'conn-1', login = 'alice') {
  const t = 'fat_' + id.padEnd(43, 'x');
  await h.db.prepare('INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES (?, ?, 1, ?, ?, ?)').bind(id, login, 'Claude', JSON.stringify([NAME]), NOW).run();
  await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', ?, ?)").bind(await sha256b64(t), id, NOW + 3600).run();
  await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'refresh', ?, ?)").bind(await sha256b64('r' + id), id, NOW + 9e6).run();
  return t;
}
const mcpCall = (h, t, action, args = {}) =>
  h.send(new Request('https://connectors.flisk.si/mcp', { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call', arguments: { connector: NAME, action, args } } }) }), ON);
const body = async (res) => JSON.parse((await res.json()).result.content[0].text);

async function world() {
  const up = createUpstream();
  const h = harness({ fetch: up.fetch });
  await saveGrant(h.db, ENV, 'alice', NAME, { access: 'access-1', refresh: 'refresh-1', expires: NOW + 3600 }, NOW);
  return { h, up, t: await agent(h) };
}

describe('waiting changes', () => {
  test('the agent\'s answer carries the link, account lists the change and approves it once', async () => {
    const { h, up, t } = await world();
    const parked = await body(await mcpCall(h, t, 'items_remove', { id: 7 }));
    expect(parked.approve_at).toBe('https://account.flisk.si/waiting');
    expect(up.state.toolCalls.filter((c) => c.name === 'remove_item').length).toBe(0);

    const list = await (await h.get('/api/pending', { auth: await acct(['approve']) })).json();
    expect(list.waiting.length).toBe(1);
    expect(list.waiting[0]).toMatchObject({ id: parked.pending.id, connector: NAME, action: 'items_remove' });
    expect(JSON.stringify(list)).not.toContain('args');

    const ok = await h.post(`/api/pending/${parked.pending.id}/approve`, {}, { auth: await acct(['approve']) });
    expect(ok.status).toBe(200);
    expect(up.state.toolCalls.filter((c) => c.name === 'remove_item').length).toBe(1);
    expect((await h.post(`/api/pending/${parked.pending.id}/approve`, {}, { auth: await acct(['approve']) })).status).toBe(410);
    expect((await (await h.get('/api/pending', { auth: await acct(['approve']) })).json()).waiting).toEqual([]);
  });

  test('the agent itself can never approve, and account cannot approve another person\'s change or a chat change', async () => {
    const { h, up, t } = await world();
    const parked = await body(await mcpCall(h, t, 'items_remove', { id: 7 }));
    const path = `/api/pending/${parked.pending.id}/approve`;
    expect((await h.send(new Request('https://connectors.flisk.si' + path, { method: 'POST', headers: { authorization: `Bearer ${t}` } }), ON)).status).toBe(401);
    expect((await h.post(path, {}, { auth: await acct(['approve'], 'mallory') })).status).toBe(404);
    expect((await h.post(path, {}, { auth: await acct(['read', 'manage']) })).status).toBe(403);
    const chatRow = await (await h.post('/api/call', { connector: NAME, action: 'items_remove', args: { id: 1 } }, { auth: await chat(['write']) })).json();
    expect((await h.post(`/api/pending/${chatRow.pending.id}/approve`, {}, { auth: await acct(['approve']) })).status).toBe(404);
    expect(up.state.toolCalls.filter((c) => c.name === 'remove_item').length).toBe(0);
  });

  test('a change older than 10 minutes is not listed and not approved', async () => {
    let now = NOW;
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, now: () => now });
    await saveGrant(h.db, ENV, 'alice', NAME, { access: 'access-1', refresh: 'refresh-1', expires: NOW + 9999 }, NOW);
    const t = 'fat_' + 'conn-1'.padEnd(43, 'x');
    await h.db.prepare('INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES (?, ?, 1, ?, ?, ?)').bind('conn-1', 'alice', 'Claude', JSON.stringify([NAME]), NOW).run();
    await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', ?, ?)").bind(await sha256b64(t), 'conn-1', NOW + 9999).run();
    const parked = await body(await mcpCall(h, t, 'items_remove', { id: 7 }));
    now += 601;
    expect((await (await h.get('/api/pending', { auth: `App ${await token({ app: 'account', scopes: ['approve'], login: 'alice', exp: now + 60 }, SECRETS.account)}` })).json()).waiting).toEqual([]);
    expect((await h.post(`/api/pending/${parked.pending.id}/approve`, {}, { auth: `App ${await token({ app: 'account', scopes: ['approve'], exp: now + 60 }, SECRETS.account)}` })).status).toBe(410);
  });
});

describe('the agent learns what happened to its change (ADR 0154)', () => {
  const outcome = async (h, t, id) => {
    const res = await h.send(new Request(`https://connectors.flisk.si/agent/pending/${id}`, { headers: { authorization: `Bearer ${t}` } }), ON);
    return { status: res.status, body: await res.json() };
  };
  const approve = async (h, id) => h.post(`/api/pending/${id}/approve`, {}, { auth: await acct(['approve']) });
  const park = async (h, t) => (await body(await mcpCall(h, t, 'items_remove', { id: 7 }))).pending.id;

  test('waiting, then done, without the answer of the call', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    expect(await outcome(h, t, id)).toEqual({ status: 200, body: { status: 'waiting' } });
    await approve(h, id);
    expect(await outcome(h, t, id)).toEqual({ status: 200, body: { status: 'done' } });
  });

  test('failed, with the reason the person saw', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    await h.db.prepare('DELETE FROM grants').run();
    const seen = await (await approve(h, id)).json();
    expect(await outcome(h, t, id)).toEqual({ status: 200, body: { status: 'failed', reason: seen.message ?? seen.error } });
  });

  test('expired after 10 minutes, also when nobody looked at it', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    await h.db.prepare('UPDATE pending SET created = created - 601').run();
    expect((await outcome(h, t, id)).body).toEqual({ status: 'expired' });
  });

  test('not for another person, another connector, an app or nobody', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    expect((await outcome(h, await agent(h, 'conn-bob', 'bob'), id)).status).toBe(404);
    const fewer = await agent(h, 'conn-2');
    await h.db.prepare("UPDATE agent_connections SET connectors = '[\"maps\"]' WHERE id = 'conn-2'").run();
    expect((await outcome(h, fewer, id)).status).toBe(404);
    expect((await outcome(h, 'nothing', id)).status).toBe(401);
    const chatRow = await (await h.post('/api/call', { connector: NAME, action: 'items_remove', args: { id: 1 } }, { auth: await chat(['write']) })).json();
    expect((await outcome(h, t, chatRow.pending.id)).status).toBe(404);
  });

  test('a service that did not answer and a call that never finished say that it may have happened', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    await h.db.prepare("UPDATE pending SET status = 'running', created = created - 901").run();
    expect((await outcome(h, t, id)).body).toEqual({ status: 'failed', reason: expect.stringContaining('may have happened') });

    const up = createUpstream();
    const slow = harness({ fetch: (url, init) => (String(init?.body).includes('remove_item') ? Promise.reject(new Error('connection reset')) : up.fetch(url, init)) });
    await saveGrant(slow.db, ENV, 'alice', NAME, { access: 'access-1', refresh: 'refresh-1', expires: NOW + 3600 }, NOW);
    const agentToken = await agent(slow);
    const other = await park(slow, agentToken);
    expect((await approve(slow, other)).status).toBe(502);
    expect((await outcome(slow, agentToken, other)).body).toEqual({ status: 'failed', reason: expect.stringContaining('may have happened') });
  });

  // The MCP tool (ADR 0155): the same answers, for agents such as Claude that can only use tools.
  const status = async (h, t, id) => {
    const { result } = await (await h.send(new Request('https://connectors.flisk.si/mcp', { method: 'POST', headers: { authorization: t.startsWith('App ') ? t : `Bearer ${t}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_status', arguments: { id } } }) }), ON)).json();
    return { ...JSON.parse(result.content[0].text), isError: result.isError };
  };

  test('request_status says the same: waiting, done, failed with the reason, expired', async () => {
    const { h, t } = await world();
    const [first, second, third] = [await park(h, t), await park(h, t), await park(h, t)];
    expect(await status(h, t, first)).toEqual({ status: 'waiting', isError: false });
    await approve(h, first);
    expect(await status(h, t, first)).toEqual({ status: 'done', isError: false });
    await h.db.prepare('UPDATE pending SET created = created - 601 WHERE id = ?').bind(third).run();
    expect((await status(h, t, third)).status).toBe('expired');
    await h.db.prepare('DELETE FROM grants').run();
    await approve(h, second);
    expect(await status(h, t, second)).toEqual({ status: 'failed', reason: expect.any(String), isError: false });
  });

  test('request_status hides the changes of others, refuses an app and a missing id', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    expect((await status(h, await agent(h, 'conn-bob', 'bob'), id)).error).toBe('not_found');
    const fewer = await agent(h, 'conn-2');
    await h.db.prepare("UPDATE agent_connections SET connectors = '[\"maps\"]' WHERE id = 'conn-2'").run();
    expect((await status(h, fewer, id)).error).toBe('not_found');
    expect((await status(h, await chat(['read']), id)).error).toBe('agents_only');
    expect((await status(h, t, undefined)).error).toBe('args');
  });

  test('request_status uses none of the calls of the day', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    const count = async () => (await h.db.prepare('SELECT count(*) AS n FROM agent_calls').first()).n;
    const before = await count();
    await status(h, t, id);
    expect(await count()).toBe(before);
  });

  test('looking uses none of the calls of the day', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    const before = (await h.db.prepare('SELECT count(*) AS n FROM agent_calls').first()).n;
    await outcome(h, t, id);
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_calls').first()).n).toBe(before);
  });
});

describe('the person refuses a change (ADR 0156)', () => {
  const answer = async (h, id, verb, auth) => {
    const res = await h.post(`/api/pending/${id}/${verb}`, {}, { auth: auth ?? (await acct(['approve'])) });
    return { status: res.status, body: await res.json() };
  };
  const park = async (h, t) => (await body(await mcpCall(h, t, 'items_remove', { id: 7 }))).pending.id;
  const asked = async (h, t, id) => (await h.send(new Request(`https://connectors.flisk.si/agent/pending/${id}`, { headers: { authorization: `Bearer ${t}` } }), ON)).json();
  const removed = (up) => up.state.toolCalls.filter((c) => c.name === 'remove_item').length;
  const REFUSED = { status: 200, body: { refused: true } };
  const TOO_LATE = { status: 410, body: { error: 'expired_or_used' } };

  test('it never runs, leaves the list, cannot be approved afterwards, and the agent is told on both ways', async () => {
    const { h, up, t } = await world();
    const id = await park(h, t);
    expect(await answer(h, id, 'refuse')).toEqual(REFUSED);
    expect(await answer(h, id, 'refuse')).toEqual(REFUSED);
    expect(await answer(h, id, 'approve')).toEqual(TOO_LATE);
    expect(removed(up)).toBe(0);
    expect((await (await h.get('/api/pending', { auth: await acct(['approve']) })).json()).waiting).toEqual([]);
    expect(await asked(h, t, id)).toEqual({ status: 'refused' });
    const tool = await h.send(new Request('https://connectors.flisk.si/mcp', { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_status', arguments: { id } } }) }), ON);
    expect(await body(tool)).toEqual({ status: 'refused' });
    // Still refused later, not expired.
    await h.db.prepare('UPDATE pending SET created = created - 9999').run();
    expect(await asked(h, t, id)).toEqual({ status: 'refused' });
  });

  test('only who may approve it can refuse it, and an agent never can', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    expect((await h.send(new Request(`https://connectors.flisk.si/api/pending/${id}/refuse`, { method: 'POST', headers: { authorization: `Bearer ${t}` } }), ON)).status).toBe(401);
    expect((await answer(h, id, 'refuse', await acct(['approve'], 'mallory'))).status).toBe(404);
    expect((await answer(h, id, 'refuse', await acct(['read', 'manage']))).status).toBe(403);
    expect((await answer(h, id, 'refuse', await chat(['approve']))).status).toBe(404);
    expect((await h.get(`/api/pending/${id}/refuse`, { auth: await acct(['approve']) })).status).toBe(405);
    const chatRow = await (await h.post('/api/call', { connector: NAME, action: 'items_remove', args: { id: 1 } }, { auth: await chat(['write']) })).json();
    expect((await answer(h, chatRow.pending.id, 'refuse')).status).toBe(404);
    expect(await asked(h, t, id)).toEqual({ status: 'waiting' });
    expect((await answer(h, id, 'approve')).status).toBe(200);
  });

  test('too late after it was approved or has expired', async () => {
    const { h, up, t } = await world();
    const done = await park(h, t);
    await answer(h, done, 'approve');
    expect(await answer(h, done, 'refuse')).toEqual(TOO_LATE);
    expect(await asked(h, t, done)).toEqual({ status: 'done' });
    expect(removed(up)).toBe(1);
    const old = await park(h, t);
    await h.db.prepare('UPDATE pending SET created = created - 601 WHERE id = ?').bind(old).run();
    expect(await answer(h, old, 'refuse')).toEqual(TOO_LATE);
    expect(await asked(h, t, old)).toEqual({ status: 'expired' });
  });

  test('a double click on refuse shows no error', async () => {
    const { h, t } = await world();
    const id = await park(h, t);
    expect(await Promise.all([answer(h, id, 'refuse'), answer(h, id, 'refuse')])).toEqual([REFUSED, REFUSED]);
  });

  test('approve and refuse at the same moment: one wins, and a refused change did not run', async () => {
    const { h, up, t } = await world();
    const id = await park(h, t);
    const [no, yes] = await Promise.all([answer(h, id, 'refuse'), answer(h, id, 'approve')]);
    expect([no.status, yes.status].sort()).toEqual([200, 410]);
    expect(removed(up)).toBe(yes.status === 200 ? 1 : 0);
  });
});

describe('agents list and disconnect', () => {
  test('the list shows name, connectors, last use, calls today and recent calls, only for this person', async () => {
    const { h, t } = await world();
    await agent(h, 'conn-other', 'bob');
    await mcpCall(h, t, 'items_list');
    const list = await (await h.get('/api/agents', { auth: await acct(['read']) })).json();
    expect(list.agents.length).toBe(1);
    expect(list.agents[0]).toMatchObject({ id: 'conn-1', name: 'Claude', connectors: [NAME], calls_today: 1, last_used: NOW });
    expect(list.agents[0].recent).toEqual([{ at: NOW, connector: NAME, action: 'items_list', code: 200 }]);
  });

  test('disconnecting one ends its tokens at once and leaves the other', async () => {
    const { h, t } = await world();
    const t2 = await agent(h, 'conn-2');
    const res = await h.post('/api/agents/disconnect', { id: 'conn-1' }, { auth: await acct(['manage']) });
    expect(await res.json()).toEqual({ disconnected: 1 });
    expect((await mcpCall(h, t, 'items_list')).status).toBe(401);
    expect((await mcpCall(h, t2, 'items_list')).status).toBe(200);
    expect((await h.db.prepare("SELECT count(*) AS n FROM agent_tokens WHERE conn_id = 'conn-1'").first()).n).toBe(0);
  });

  test("another person's connection cannot be disconnected", async () => {
    const { h, t } = await world();
    const res = await h.post('/api/agents/disconnect', { id: 'conn-1' }, { auth: await acct(['manage'], 'mallory') });
    expect(await res.json()).toEqual({ disconnected: 0 });
    expect((await mcpCall(h, t, 'items_list')).status).toBe(200);
  });

  test('Disconnect all (revoke-all) includes agents', async () => {
    const { h, t } = await world();
    const t2 = await agent(h, 'conn-2');
    const res = await h.post('/api/revoke-all', {}, { auth: await acct(['manage']) });
    expect((await res.json()).revoked).toBe(3);
    for (const x of [t, t2]) expect((await mcpCall(h, x, 'items_list')).status).toBe(401);
  });

  test('revoke-all from chat (a sign-out) leaves agents alone', async () => {
    const { h, t } = await world();
    expect((await h.post('/api/revoke-all', {}, { auth: await chat(['manage']) })).status).toBe(200);
    expect((await mcpCall(h, t, 'items_list')).status).toBe(200);
  });

  test('the list and disconnect need their scopes', async () => {
    const { h } = await world();
    expect((await h.get('/api/agents', { auth: await acct(['manage']) })).status).toBe(403);
    expect((await h.get('/api/pending', { auth: await acct(['read']) })).status).toBe(403);
    expect((await h.post('/api/agents/disconnect', { all: true }, { auth: await acct(['read']) })).status).toBe(403);
    expect((await h.post('/api/agents/disconnect', {}, { auth: await acct(['manage']) })).status).toBe(400);
  });
});
