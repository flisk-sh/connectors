// Upstream calls have a deadline: a silent upstream is answered 504 in bounded time, never a hang (the MCP run and the generic GET).
import { describe, expect, test } from 'bun:test';
import { runTool } from '../src/upstream.js';
import { createCatalog } from '../src/catalog.js';
import { appAuth, harness } from './support.js';

const HUNG = 'HUNG';
// The value of promise, or HUNG when it has not settled within ms.
const settles = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(HUNG), ms))]);
const DESC = { mcp: 'https://mcp.example/mcp' };
const TIMED_OUT = { status: 504, error: 'upstream timeout' };
// A fetch that never answers and ignores its signal.
const neverFetch = () => new Promise(() => {});
// A fetch that never answers on its own, but rejects when its signal aborts, the way a real fetch does.
const honoursSignal = (url, init) =>
  new Promise((_, reject) => {
    if (init && init.signal) init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });
const rpcJson = (msg, extra = {}) => new Response(JSON.stringify(msg), { status: 200, headers: { 'content-type': 'application/json', ...extra } });

describe('the MCP run (runTool) has a deadline', () => {
  test('an upstream that never answers the first request is a 504 in bounded time, not a hang', async () => {
    const out = await settles(runTool(DESC, neverFetch, 'tok', 'list', {}, { timeoutMs: 200 }), 5000);
    expect(out).toEqual(TIMED_OUT);
  });

  test('an upstream that never answers, honouring the signal, is a 504 too', async () => {
    const out = await settles(runTool(DESC, honoursSignal, 'tok', 'list', {}, { timeoutMs: 200 }), 5000);
    expect(out).toEqual(TIMED_OUT);
  });

  test('an upstream that answers initialize and then stalls on tools/call is a 504 in bounded time', async () => {
    const fetchImpl = (url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === 'initialize') return Promise.resolve(rpcJson({ jsonrpc: '2.0', id: body.id, result: {} }));
      if (body.method === 'notifications/initialized') return Promise.resolve(new Response(null, { status: 202 }));
      return new Promise(() => {}); // tools/call never answers
    };
    const out = await settles(runTool(DESC, fetchImpl, 'tok', 'list', {}, { timeoutMs: 200 }), 5000);
    expect(out).toEqual(TIMED_OUT);
  });

  test('an answer inside the deadline is still returned as a 200 result', async () => {
    const fetchImpl = (url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === 'initialize') return Promise.resolve(rpcJson({ jsonrpc: '2.0', id: body.id, result: {} }));
      if (body.method === 'notifications/initialized') return Promise.resolve(new Response(null, { status: 202 }));
      return Promise.resolve(rpcJson({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'ok' }] } }));
    };
    const out = await settles(runTool(DESC, fetchImpl, 'tok', 'list', {}, { timeoutMs: 5000 }), 6000);
    expect(out).toEqual({ status: 200, result: { content: [{ type: 'text', text: 'ok' }] } });
  });
});

describe('the generic GET transport has a deadline even when the fetch ignores its signal', () => {
  const generic = {
    service: 'probe',
    kind: 'none',
    origin: 'https://demo.example',
    auth: 'none',
    capabilities: [{ id: 'lookup', title: 'Lookup', does: 'Looks one item up.', access: 'read', http: 'GET https://demo.example/item/{q}', input: { q: 'text' } }],
  };

  test('POST /api/call with a fetch that never answers is a 504 upstream timeout, not a hang', async () => {
    const h = harness({ catalog: createCatalog({ probe: generic }), fetch: neverFetch });
    const res = await settles(h.post('/api/call', { connector: 'probe', action: 'lookup', args: { q: 'a' } }, { auth: await appAuth(['read']) }), 15000);
    expect(res).not.toBe(HUNG);
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'upstream timeout' });
  }, 20000);
});

describe('the MCP run caps the bytes it reads', () => {
  // An answer to tools/call padded past the cap, sent in one body with no content-length (a streamed answer).
  const hugeAnswer = (id) => {
    const pad = 'x'.repeat(2_000_000);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: pad }] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  test('an oversize tools/call answer is a 502 upstream, not a 200 that buffers the whole body', async () => {
    const fetchImpl = (url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === 'initialize') return Promise.resolve(rpcJson({ jsonrpc: '2.0', id: body.id, result: {} }));
      if (body.method === 'notifications/initialized') return Promise.resolve(new Response(null, { status: 202 }));
      return Promise.resolve(hugeAnswer(body.id));
    };
    const out = await settles(runTool(DESC, fetchImpl, 'tok', 'list', {}, { timeoutMs: 5000 }), 6000);
    expect(out.status).toBe(502);
    expect(out.error).toBe('upstream answer too large');
  });
});
