import { expect, test } from 'bun:test';
import { handle } from '../src/index.js';

const KEY = `gelp_${'a1'.repeat(16)}`;
const post = (path, key, body, env = { GEL_PROBE_KEY: KEY }) =>
  handle(new Request(`https://connectors.flisk.si${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
const call = rpc('tools/call', { name: 'list_connections', arguments: {} });

test("GEL's probe key runs the handshake and lists the tools", async () => {
  expect((await (await post('/mcp', KEY, rpc('initialize', { protocolVersion: '2025-06-18' }))).json()).result.serverInfo.name).toBe('flisk-connectors');
  expect((await (await post('/mcp', KEY, rpc('tools/list'))).json()).result.tools.length).toBeGreaterThan(0);
});

test('the probe key never calls a tool, alone or in a batch', async () => {
  expect((await (await post('/mcp', KEY, call)).json()).error.code).toBe(-32001);
  const batch = await (await post('/mcp', KEY, [rpc('tools/list'), call])).json();
  expect(batch[0].result.tools.length).toBeGreaterThan(0);
  expect(batch[1].error.code).toBe(-32001);
});

test('another key, a missing or malformed secret, and every other route are refused', async () => {
  expect((await post('/mcp', `gelp_${'b2'.repeat(16)}`, rpc('tools/list'))).status).toBe(401);
  expect((await post('/mcp', KEY, rpc('tools/list'), {})).status).toBe(401);
  expect((await post('/mcp', '', rpc('tools/list'), { GEL_PROBE_KEY: '' })).status).toBe(401);
  for (const path of ['/api/call', '/api/revoke-all', '/api/revoke']) expect((await post(path, KEY, {})).status).toBe(401);
});
