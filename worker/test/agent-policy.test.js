// ADR 0128, step c: what an outside agent may do, its daily limit, and the record of its calls.
import { describe, expect, test } from 'bun:test';
import { ENV, NAME, NOW, createUpstream, harness } from './support.js';
import { APP_POLICY } from '../src/app-policy.js';
import { sha256b64 } from '../src/agents.js';
import { saveGrant } from '../src/vault.js';

const ON = { ...ENV, AGENTS_ENABLED: '1' };

// A connection and an access token put straight into the database, so these tests need no sign-in.
async function agent(h, connectors, id = 'conn-1') {
  const token = 'fat_' + id.padEnd(43, 'x');
  await h.db.prepare('INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES (?, ?, 1, ?, ?, ?)').bind(id, 'alice', 'Claude', JSON.stringify(connectors), NOW).run();
  await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', ?, ?)").bind(await sha256b64(token), id, NOW + 3600).run();
  return token;
}
const tool = (h, token, name, args, env = ON) =>
  h.send(new Request('https://connectors.flisk.si/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), env);
const answer = async (res) => JSON.parse((await res.json()).result.content[0].text);
const call = (h, token, connector, action, args = {}, env) => tool(h, token, 'call', { connector, action, args }, env);

async function world(connectors = [NAME]) {
  const up = createUpstream();
  const h = harness({ fetch: up.fetch });
  await saveGrant(h.db, ENV, 'alice', NAME, { access: 'access-1', refresh: 'refresh-1', expires: NOW + 3600 }, NOW);
  return { h, up, token: await agent(h, connectors) };
}

describe('agent policy', () => {
  test('read, write and spend; never approve or manage; no connect start', () => {
    expect(APP_POLICY.agent.scopes).toEqual(['read', 'write', 'spend']);
    expect(APP_POLICY.agent.origin).toBeNull();
    expect(APP_POLICY.agent.connect).toEqual([]);
  });

  test('a read runs at once; a write waits as a pending row; a secret action stays refused', async () => {
    const { h, up, token } = await world();
    expect((await call(h, token, NAME, 'items_list')).status).toBe(200);
    const read = await answer(await call(h, token, NAME, 'items_list'));
    expect(read.error).toBeUndefined();
    const before = up.state.toolCalls.length;
    const write = await answer(await call(h, token, NAME, 'items_remove', { id: 1 }));
    expect(write.pending.action).toBe('items_remove');
    expect(up.state.toolCalls.length).toBe(before);
    const row = await h.db.prepare('SELECT login, app FROM pending').first();
    expect(row).toEqual({ login: 'alice', app: 'agent' });
    expect((await answer(await call(h, token, NAME, 'key_reveal'))).error).toBe('secret_action');
  });

  test('only ticked connectors: list, describe and call', async () => {
    const { h, token } = await world(['maps']);
    expect((await answer(await call(h, token, NAME, 'items_list'))).error).toBe('not_ticked');
    expect((await answer(await tool(h, token, 'describe', { connector: NAME }))).error).toBe('not_ticked');
    expect((await answer(await tool(h, token, 'describe', { connector: NAME }))).message).toContain(`https://account.flisk.si/agents/add?agent=conn-1&connector=${NAME}`);
    const names = (await answer(await tool(h, token, 'list_connections', {}))).connections.map((c) => c.name);
    expect(names).toEqual(['maps']);
  });

  test('a connector added later is not included', async () => {
    const { h, token } = await world([NAME]);
    expect((await answer(await call(h, token, 'maps', 'places'))).error).toBe('not_ticked');
  });
});

describe('daily limit and record', () => {
  test('500 calls a day by default; past the limit a refusal that is not recorded', async () => {
    const { h, token } = await world();
    const env = { ...ON, AGENT_DAILY_CALLS: '3' };
    for (let i = 0; i < 3; i++) expect((await answer(await call(h, token, NAME, 'items_list', {}, env))).error).toBeUndefined();
    expect((await answer(await call(h, token, NAME, 'items_list', {}, env))).error).toBe('daily_limit');
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_calls').first()).n).toBe(3);
    const { DEFAULT_DAILY_CALLS } = await import('../src/agents.js');
    expect(DEFAULT_DAILY_CALLS).toBe(500);
  });

  test('another connection has its own count', async () => {
    const { h, token } = await world();
    const other = await agent(h, [NAME], 'conn-2');
    const env = { ...ON, AGENT_DAILY_CALLS: '1' };
    await call(h, token, NAME, 'items_list', {}, env);
    expect((await answer(await call(h, token, NAME, 'items_list', {}, env))).error).toBe('daily_limit');
    expect((await answer(await call(h, other, NAME, 'items_list', {}, env))).error).toBeUndefined();
  });

  test('one row per call with time, connection, connector, action and code; no arguments, no answer', async () => {
    const { h, token } = await world();
    await call(h, token, NAME, 'items_list', { query: 'SECRET-ARGUMENT' });
    await call(h, token, NAME, 'items_remove', { id: 'SECRET-ID' });
    const rows = (await h.db.prepare('SELECT * FROM agent_calls ORDER BY rowid').all()).results;
    expect(rows).toEqual([
      { at: NOW, conn_id: 'conn-1', connector: NAME, action: 'items_list', code: 200 },
      { at: NOW, conn_id: 'conn-1', connector: NAME, action: 'items_remove', code: 202 },
    ]);
    expect(JSON.stringify((await h.db.prepare('SELECT * FROM agent_calls').all()).results)).not.toContain('SECRET');
  });

  test('rows older than 30 days are swept', async () => {
    const { h, token } = await world();
    await h.db.prepare("INSERT INTO agent_calls VALUES (?, 'conn-1', 'x', 'y', 200)").bind(NOW - 31 * 86400).run();
    const real = Math.random;
    Math.random = () => 0;
    try { await call(h, token, NAME, 'items_list'); } finally { Math.random = real; }
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_calls WHERE at < ?').bind(NOW - 30 * 86400).first()).n).toBe(0);
  });
});
