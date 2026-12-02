// An upstream MCP server that echoes the bearer token in its error text must not hand that token back to the caller.
import { describe, expect, test } from 'bun:test';
import { runTool } from '../src/upstream.js';
import { DESC, NAME, NOW, appAuth, createUpstream, harness } from './support.js';
import { saveGrant } from '../src/vault.js';

const MCP_DESC = { mcp: DESC.mcp };
const TOKEN = 'access-1';
const json = (body, headers = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } });

// initialize and the initialized notice succeed; tools/call answers with the given JSON-RPC body.
function toolsCallAnswers(answer) {
  return (url, init) => {
    if (String(url) !== DESC.mcp) return Promise.reject(new Error('unexpected url'));
    const body = JSON.parse(init.body);
    if (body.method === 'initialize') return Promise.resolve(json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }, { 'mcp-session-id': 's1' }));
    if (body.method === 'notifications/initialized') return Promise.resolve(new Response(null, { status: 202 }));
    return Promise.resolve(answer(body));
  };
}

describe('a token echoed in upstream error text is redacted before runTool returns', () => {
  test('a JSON-RPC error message that carries the bearer token never reaches the caller', async () => {
    const fetch = toolsCallAnswers((body) => json({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: `bad bearer ${TOKEN}` } }));
    const out = await runTool(MCP_DESC, fetch, TOKEN, 'list', {}, { timeoutMs: 5000 });
    expect(out.status).toBe(502);
    expect(out.error).toBe('upstream error');
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  test('an isError tool result whose text carries the token is scrubbed', async () => {
    const fetch = toolsCallAnswers((body) =>
      json({ jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: `denied for ${TOKEN}` }] } }),
    );
    const out = await runTool(MCP_DESC, fetch, TOKEN, 'list', {}, { timeoutMs: 5000 });
    expect(out.status).toBe(200);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out.result.content[0].text).toBe('denied for [redacted]');
  });
});

describe('the gateway does not echo the token from an MCP error', () => {
  test('POST /api/call on an oauth MCP read answers without the access token', async () => {
    const up = createUpstream();
    const fetch = (url, init) => {
      if (String(url) === DESC.mcp && JSON.parse(init.body).method === 'tools/call') {
        const body = JSON.parse(init.body);
        return Promise.resolve(json({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: `bad bearer ${TOKEN}` } }));
      }
      return up.fetch(url, init);
    };
    const h = harness({ fetch });
    await saveGrant(h.db, { VAULT_KEY: 'vault-key-for-tests-0123456789' }, 'alice', NAME, { access: TOKEN, refresh: 'refresh-1', expires: NOW + 3600 }, NOW);
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(TOKEN);
  });
});
