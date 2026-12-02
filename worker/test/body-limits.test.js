// Sizes are capped on the MCP and adapter path: a tools/call answer over 1 MB is a 502 (never a 20 MB text answer),
// and a request body over 1 MiB is a 413 before it is parsed, on /api/call and /mcp alike.
import { describe, expect, test } from 'bun:test';
import { runTool } from '../src/upstream.js';
import { NAME, appAuth, createUpstream, harness, URL_BASE } from './support.js';

const DESC = { mcp: 'https://mcp.example/mcp' };
const TOO_LARGE_ANSWER = { status: 502, error: 'upstream answer too large' };

// An MCP server whose tools/call answer is a text part of the given size.
function bigAnswerFetch(bytes) {
  return async (url, init) => {
    const msg = JSON.parse(init.body);
    if (msg.id === undefined) return new Response(null, { status: 202 });
    if (msg.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }), {
        headers: { 'content-type': 'application/json', 'mcp-session-id': 's1' },
      });
    }
    const text = 'x'.repeat(bytes);
    const out = { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } };
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
  };
}

describe('upstream answers are capped', () => {
  test('a tools/call answer of 20 MB is a 502, not a 200 carrying the whole body', async () => {
    const out = await runTool(DESC, bigAnswerFetch(20 * 1024 * 1024), 'tok', 'projects_list', {});
    expect(out).toEqual(TOO_LARGE_ANSWER);
  });

  test('an answer under the cap is still returned as a 200', async () => {
    const out = await runTool(DESC, bigAnswerFetch(1000), 'tok', 'projects_list', {});
    expect(out.status).toBe(200);
    expect(out.result.content[0].text.length).toBe(1000);
  });
});

describe('request bodies are capped', () => {
  const big = (n) => ({ connector: NAME, action: 'items_list', args: { pad: 'p'.repeat(n) } });

  test('/api/call with a 1.1 MB body is a 413 and never reaches upstream', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    const res = await h.post('/api/call', big(1_100_000), { auth: await appAuth(['read']) });
    expect(res.status).toBe(413);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(up.state.toolCalls.length).toBe(0);
  });

  test('/api/call with a small body still works', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: { pad: 'p' } }, { auth: await appAuth(['read']) });
    expect(res.status).not.toBe(413);
  });

  test('/mcp with a 1.1 MB body is a 413', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call', arguments: { pad: 'p'.repeat(1_100_000) } } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(413);
  });
});
