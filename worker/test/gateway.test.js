// Gateway: mutation refusal, write -> pending -> approve (once, then 410), MCP tools, refresh on 401 and on expiry.
import { describe, expect, test } from 'bun:test';
import { DESC, NAME, NOW, appAuth, createUpstream, harness } from './support.js';
import { claimRefresh, markNeedsReconnect, saveGrant } from '../src/vault.js';
import { createLimiter } from '../src/rate-limit.js';
import { ENV } from './support.js';
import { createCatalog } from '../src/catalog.js';
import { exchangeCode } from '../src/oauth.js';

const GRANT = { access: 'access-old', refresh: 'refresh-old', expires: NOW + 3600 };

async function seeded(h, grant = GRANT) {
  await saveGrant(h.db, { VAULT_KEY: 'vault-key-for-tests-0123456789' }, 'alice', NAME, grant, NOW);
}

const toolCallCount = (up, name) => up.state.toolCalls.filter((t) => t.name === name).length;

describe('read actions', () => {
  test('a read whose args mention mutation or subscription is refused 400 and never sent upstream', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h, { ...GRANT, access: 'access-1' });
    for (const args of [{ query: 'mutation { x }' }, { query: 'query { a }  SUBSCRIPTION s' }, { nested: { document: ['ok', 'Mutation'] } }]) {
      const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args }, { auth: await appAuth(['read']) });
      expect(res.status).toBe(400);
    }
    expect(up.state.toolCalls.length).toBe(0);
  });

  test('a read with the write scope only is 403; an unknown action is 404; a secret action is 403', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await seeded(h);
    const scoped = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['write']) });
    expect(scoped.status).toBe(403);
    const unknown = await h.post('/api/call', { connector: NAME, action: 'nope', args: {} }, { auth: await appAuth(['read']) });
    expect(unknown.status).toBe(404);
    const secret = await h.post('/api/call', { connector: NAME, action: 'key_reveal', args: {} }, { auth: await appAuth(['read']) });
    expect(secret.status).toBe(403);
  });

  test('a read without a connection is 409 not_connected', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('not_connected');
  });

  test('a platform connector without an adapter answers 501 for now', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const pod = await h.post('/api/call', { connector: 'fleet', action: 'pod', args: {} }, { auth: await appAuth(['spend']) });
    expect(pod.status).toBe(501);
    expect(await pod.json()).toEqual({ error: 'not wired yet' });
  });
});

describe('write -> pending -> approve', () => {
  test('a write creates a pending row (202); approve runs it once; a second approve is 410', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h);
    const created = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: await appAuth(['write']) },
    );
    expect(created.status).toBe(202);
    const { pending } = await created.json();
    expect(pending).toMatchObject({ connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } });
    expect(up.state.toolCalls.length).toBe(0);

    const approver = await appAuth(['approve']);
    const first = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: approver });
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.result.untrusted).toBe(true);
    expect(body.result.source).toBe(NAME);
    expect(toolCallCount(up, 'remove_item')).toBe(1);
    expect(up.state.toolCalls.find((t) => t.name === 'remove_item').arguments).toEqual({ id: 7, reason: 'dup' });

    const second = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: approver });
    expect(second.status).toBe(410);
    expect(toolCallCount(up, 'remove_item')).toBe(1);
  });

  test('a write without a connection is 409 not_connected up front: no pending row, nothing to approve', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    const res = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: await appAuth(['write']) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('not_connected');
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
    expect(up.state.toolCalls.length).toBe(0);
  });

  test('a write on a connection that needs reconnect is 409 needs_reconnect up front, with no pending row', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await seeded(h);
    await markNeedsReconnect(h.db, 'alice', NAME, 'revoked', NOW);
    const res = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: await appAuth(['write']) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('needs_reconnect');
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
  });

  test('a write needs the write scope; approve needs the approve scope and the same login', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h);
    expect((await h.post('/api/call', { connector: NAME, action: 'items_remove', args: {} }, { auth: await appAuth(['read']) })).status).toBe(403);
    const created = await h.post('/api/call', { connector: NAME, action: 'items_remove', args: {} }, { auth: await appAuth(['write']) });
    const { pending } = await created.json();
    expect((await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['read']) })).status).toBe(403);
    expect((await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve'], { login: 'bob' }) })).status).toBe(404);
  });

  test('a pending call older than 10 minutes is 410 and never runs', async () => {
    const up = createUpstream();
    let now = NOW;
    const h = harness({ fetch: up.fetch, now: () => now });
    await seeded(h);
    const created = await h.post('/api/call', { connector: NAME, action: 'items_remove', args: {} }, { auth: await appAuth(['write']) });
    const { pending } = await created.json();
    now = NOW + 601;
    const res = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve'], { exp: now + 60 }) });
    expect(res.status).toBe(410);
    expect(toolCallCount(up, 'remove_item')).toBe(0);
  });

  test('tampered args are refused 409 and the call does not run', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h);
    const created = await h.post('/api/call', { connector: NAME, action: 'items_remove', args: { id: 1 } }, { auth: await appAuth(['write']) });
    const { pending } = await created.json();
    h.db.raw.run('UPDATE pending SET args_json = ? WHERE id = ?', ['{"id":2}', pending.id]);
    const res = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']) });
    expect(res.status).toBe(409);
    expect(toolCallCount(up, 'remove_item')).toBe(0);
  });
});

describe('MCP endpoint', () => {
  test('tools/list returns exactly the five tools', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.tools.map((t) => t.name)).toEqual(['list_connections', 'describe', 'read', 'call', 'request_status']);
    expect(body.result.tools.find((t) => t.name === 'read').annotations.readOnlyHint).toBe(true);
  });

  test('initialize, notifications and unknown methods follow JSON-RPC', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const auth = await appAuth(['read']);
    const init = await (await h.post('/mcp', { jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }, { auth })).json();
    expect(init.result.serverInfo.name).toBe('flisk-connectors');
    const note = await h.post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { auth });
    expect(note.status).toBe(202);
    const unknown = await (await h.post('/mcp', { jsonrpc: '2.0', id: 3, method: 'resources/list' }, { auth })).json();
    expect(unknown.error.code).toBe(-32601);
  });

  test('an empty JSON-RPC batch is one Invalid Request error with status 200, not 202', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/mcp', [], { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid request' } });
  });

  test('an id that is not a string, finite number or null is answered with id null', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const auth = await appAuth(['read']);
    const bodies = [
      [0],
      [false],
      { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' },
      { jsonrpc: '2.0', id: [1], method: 'ping' },
    ];
    for (const body of bodies) {
      const body2 = await (await h.post('/mcp', body, { auth })).json();
      const replies = Array.isArray(body2) ? body2 : [body2];
      expect(replies.length).toBe(1);
      expect(replies[0].id).toBe(null);
      expect(replies[0].error.code).toBe(-32600);
    }
  });

  test('string, numeric and null ids are echoed on results', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const auth = await appAuth(['read']);
    for (const id of ['abc', 7, null]) {
      const res = await (await h.post('/mcp', { jsonrpc: '2.0', id, method: 'ping' }, { auth })).json();
      expect(res.id).toBe(id);
      expect(res.result).toEqual({});
    }
  });

  test('a batch made only of notifications still answers 202', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/mcp', [{ jsonrpc: '2.0', method: 'notifications/initialized' }], { auth: await appAuth(['read']) });
    expect(res.status).toBe(202);
  });

  test('tools/call list_connections and describe answer inside MCP text content', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const auth = await appAuth(['read']);
    const list = await (await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_connections', arguments: {} } }, { auth })).json();
    expect(list.result.isError).toBe(false);
    expect(JSON.parse(list.result.content[0].text).connections.map((c) => c.name)).toContain(NAME);
    const desc = await (await h.post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'describe', arguments: { connector: NAME } } }, { auth })).json();
    const described = JSON.parse(desc.result.content[0].text);
    expect(described.actions.map((a) => a.id)).not.toContain('key_reveal');
    expect(described.actions.every((a) => a.access)).toBe(true);
  });

  test('tools/call call runs a write as a pending row and reports it as not an error', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h);
    const res = await (await h.post('/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'call', arguments: { connector: NAME, action: 'items_remove', args: { id: 3 } } } }, { auth: await appAuth(['read', 'write']) })).json();
    expect(res.result.isError).toBe(false);
    expect(JSON.parse(res.result.content[0].text).pending.action).toBe('items_remove');
    expect(up.state.toolCalls.length).toBe(0);
  });

  test('tools/call without params or without a tool name says which is missing, not unknown tool', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const auth = await appAuth(['read']);
    const noParams = await (await h.post('/mcp', { jsonrpc: '2.0', id: 6, method: 'tools/call' }, { auth })).json();
    expect(noParams.id).toBe(6);
    expect(noParams.error.code).toBe(-32602);
    expect(noParams.error.message).toBe('missing params');
    const noName = await (await h.post('/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { arguments: {} } }, { auth })).json();
    expect(noName.error.code).toBe(-32602);
    expect(noName.error.message).toBe('missing tool name');
  });

  test('an unknown tool is a JSON-RPC error; the endpoint needs the read scope', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const bad = await (await h.post('/mcp', { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'exec', arguments: {} } }, { auth: await appAuth(['read']) })).json();
    expect(bad.error.code).toBe(-32602);
    const noScope = await h.post('/mcp', { jsonrpc: '2.0', id: 5, method: 'tools/list' }, { auth: await appAuth(['approve']) });
    expect(noScope.status).toBe(403);
  });
});

describe('refresh', () => {
  test('a 401 from upstream refreshes once (CAS bumps refresh_version) and retries with the new token', async () => {
    const up = createUpstream({
      accepted: ['access-new'],
      tokenReplies: [{ status: 200, body: { access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 } }],
    });
    const h = harness({ fetch: up.fetch });
    await seeded(h);
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    const row = h.db.raw.query('SELECT refresh_version, status FROM grants WHERE login = ? AND connector = ?').get('alice', NAME);
    expect(row.refresh_version).toBe(1);
    expect(row.status).toBe('ok');
    const refreshCalls = up.state.calls.filter((c) => c.url === DESC.oauth.token);
    expect(refreshCalls.length).toBe(1);
    expect(new URLSearchParams(refreshCalls[0].init.body).get('grant_type')).toBe('refresh_token');
    expect(new URLSearchParams(refreshCalls[0].init.body).has('client_secret')).toBe(false);
  });

  test('an expiring grant refreshes before the call; the stored grant is replaced', async () => {
    const up = createUpstream({
      accepted: ['access-new'],
      tokenReplies: [{ status: 200, body: { access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 } }],
    });
    const h = harness({ fetch: up.fetch });
    await seeded(h, { access: 'access-old', refresh: 'refresh-old', expires: NOW + 30 });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(up.state.calls.filter((c) => c.url === DESC.oauth.token).length).toBe(1);
    const mcpAuth = up.state.calls.filter((c) => c.url === DESC.mcp).map((c) => c.init.headers.authorization);
    expect(mcpAuth.at(-1)).toBe('Bearer access-new');
    const row = h.db.raw.query('SELECT refresh_version FROM grants WHERE login = ? AND connector = ?').get('alice', NAME);
    expect(row.refresh_version).toBe(1);
  });

  test('a grant with no refresh token is used while its access token works, even past the stored expiry', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h, { access: 'access-1', refresh: '', expires: NOW + 30 });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(up.state.calls.filter((c) => c.url === DESC.oauth.token).length).toBe(0);
    const row = h.db.raw.query('SELECT status FROM grants WHERE login = ? AND connector = ?').get('alice', NAME);
    expect(row.status).toBe('ok');
  });

  test('a grant with no expiry (expires null) is never refreshed before a call', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seeded(h, { access: 'access-1', refresh: 'refresh-1', expires: null });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect(up.state.calls.filter((c) => c.url === DESC.oauth.token).length).toBe(0);
  });

  test('a token response without expires_in is stored as non-expiring (null), not as 3600 seconds', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ access_token: 'gho_ok' }), { status: 200 });
    const tokens = await exchangeCode(DESC, { fetchImpl, code: 'c', verifier: 'v' });
    expect(tokens.access_token).toBe('gho_ok');
    expect(tokens.expires_in).toBeNull();
  });

  test('a token endpoint that never answers is abandoned, so the exchange fails fast with a 504, not forever', async () => {
    // Honors the abort signal like fetch does; without a timeout on the token call this promise never settles.
    const fetchImpl = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason));
      });
    const started = Date.now();
    await expect(exchangeCode(DESC, { fetchImpl, code: 'c', verifier: 'v' })).rejects.toMatchObject({ status: 504 });
    expect(Date.now() - started).toBeLessThan(15000);
  }, 20000);

  test('a refused refresh marks the connector needs_reconnect (409) and the list says so', async () => {
    const up = createUpstream({
      accepted: ['never'],
      tokenReplies: [{ status: 400, body: { error: 'invalid_grant' } }],
    });
    const h = harness({ fetch: up.fetch });
    await seeded(h);
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('needs_reconnect');
    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    expect((await conns.json()).connections.find((c) => c.name === NAME).status).toBe('needs_reconnect');
  });

  test('a stale refresh loses the compare-and-swap and uses the stored token', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await seeded(h);
    h.db.raw.run('UPDATE grants SET refresh_version = 5 WHERE login = ? AND connector = ?', ['alice', NAME]);
    expect(await claimRefresh(h.db, 'alice', NAME, 4)).toBe(false);
    expect(await claimRefresh(h.db, 'alice', NAME, 5)).toBe(true);
  });
});

describe('rate limit on keyless connectors (ADR 0107)', () => {
  // maps answers its MCP call with one text block; every other URL goes to the connector upstream stub.
  const mapsAnswer = () =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Lekarna' }] } }), {
      headers: { 'content-type': 'application/json' },
    });
  const fetchWithMaps = (up) => (url, init) => {
    const u = String(url);
    if (u.startsWith('https://maps.flisk.si/') || u.startsWith('https://maps.example/')) return Promise.resolve(mapsAnswer());
    return up.fetch(url, init);
  };
  const find = { connector: 'maps', action: 'find_place', args: { q: 'pharmacy Ljubljana' } };
  // The fixture connector (for the non-listed check) and maps with its real adapter, find_place.
  const catalog = () =>
    createCatalog({
      [NAME]: DESC,
      maps: {
        service: 'maps',
        kind: 'none',
        auth: 'none',
        origin: 'https://maps.flisk.si',
        capabilities: [{ id: 'find_place', title: 'Find a place', does: 'x', access: 'read', http: 'GET /mcp', mcpTool: 'find_place', input: { q: 'x' } }],
      },
    });

  test('the 31st maps call from one IP in one minute is 429 with retry-after; another IP and a non-listed connector are unaffected', async () => {
    const up = createUpstream();
    const now = NOW * 1000;
    const h = harness({ fetch: fetchWithMaps(up), catalog: catalog(), rateLimiter: createLimiter({ now: () => now }) });
    await seeded(h);
    const auth = await appAuth(['read']);
    const call = (body, ip) => h.post('/api/call', body, { auth, headers: { 'cf-connecting-ip': ip } });

    for (let i = 0; i < 30; i += 1) {
      expect((await call(find, '198.51.100.7')).status).toBe(200);
    }
    const limited = await call(find, '198.51.100.7');
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate limited' });
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    expect((await call(find, '198.51.100.8')).status).toBe(200);
    const items = await call({ connector: NAME, action: 'items_list', args: {} }, '198.51.100.7');
    expect(items.status).not.toBe(429);
  });

  test('the per-IP limit comes from MAPS_RATE_PER_IP_PER_MIN; a bad value falls back to the default of 30', async () => {
    const up = createUpstream();
    const now = NOW * 1000;
    const h = harness({ fetch: fetchWithMaps(up), catalog: catalog(), rateLimiter: createLimiter({ now: () => now }) });
    const auth = await appAuth(['read']);
    const env = { ...ENV, MAPS_RATE_PER_IP_PER_MIN: '2' };
    const call = (ip, e = env) => h.post('/api/call', find, { auth, headers: { 'cf-connecting-ip': ip }, env: e });
    expect((await call('203.0.113.1')).status).toBe(200);
    expect((await call('203.0.113.1')).status).toBe(200);
    expect((await call('203.0.113.1')).status).toBe(429);

    const bad = { ...ENV, MAPS_RATE_PER_IP_PER_MIN: 'lots' };
    for (let i = 0; i < 30; i += 1) expect((await call('203.0.113.2', bad)).status).toBe(200);
    expect((await call('203.0.113.2', bad)).status).toBe(429);
  });
});

test('list_connections says what a connector is for, when its catalog file has an about line', async () => {
  const { CATALOG } = await import('../src/catalog.generated.js');
  const { createCatalog } = await import('../src/catalog.js');
  const h = harness({ catalog: createCatalog({ ship: CATALOG.ship, maps: CATALOG.maps }) });
  const res = await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_connections', arguments: {} } }, { auth: await appAuth(['read']) });
  const { connections } = JSON.parse((await res.json()).result.content[0].text);
  expect(connections.find((c) => c.name === 'ship').about).toContain('online');
  expect(connections.find((c) => c.name === 'maps')).not.toHaveProperty('about');
});
