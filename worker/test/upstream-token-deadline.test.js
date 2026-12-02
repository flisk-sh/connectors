// The token endpoint and the Thor adapter have a deadline too: a silent token endpoint or a silent Thor is a bounded 504,
// never an open-ended hang, and a timed-out token call leaves the stored grant as it was.
import { describe, expect, test } from 'bun:test';
import { exchangeCode } from '../src/oauth.js';
import { call as thorCall } from '../src/adapters/thor.js';

const HUNG = 'HUNG';
const settles = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(HUNG), ms))]);
const DESC = {
  name: 'probe',
  mcp: 'https://mcp.example/mcp',
  oauth: { client: 'c', redirect: 'https://x.flisk.si/cb', authorize: 'https://auth.example/authorize', token: 'https://auth.example/token', scope: 's' },
};
const neverFetch = () => new Promise(() => {});
// A fetch that never answers on its own, but rejects when its signal aborts, the way a real fetch does.
const honoursSignal = (url, init) =>
  new Promise((_, reject) => {
    if (init && init.signal) init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });
const rpcJson = (msg) => new Response(JSON.stringify(msg), { status: 200, headers: { 'content-type': 'application/json' } });

describe('the token endpoint has a deadline', () => {
  test('a token endpoint that never answers is a 504 in bounded time, not a hang', async () => {
    const pending = exchangeCode(DESC, { fetchImpl: honoursSignal, code: 'c', verifier: 'v', timeoutMs: 200 });
    const out = await settles(pending.then(() => 'resolved', (e) => e), 5000);
    expect(out).not.toBe(HUNG);
    expect(out.status).toBe(504);
  });

  test('a token endpoint that ignores its signal is still bounded', async () => {
    const pending = exchangeCode(DESC, { fetchImpl: neverFetch, code: 'c', verifier: 'v', timeoutMs: 200 });
    const out = await settles(pending.then(() => 'resolved', (e) => e), 5000);
    expect(out).not.toBe(HUNG);
    expect(out.status).toBe(504);
  });
});

describe('the Thor adapter passes a timed-out MCP run through as a 504', () => {
  test('a Thor that answers initialize and then stalls on tools/call is a 504, not a 502', async () => {
    const fetchImpl = (url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === 'initialize') return Promise.resolve(rpcJson({ jsonrpc: '2.0', id: body.id, result: {} }));
      if (body.method === 'notifications/initialized') return Promise.resolve(new Response(null, { status: 202 }));
      return honoursSignal(url, init);
    };
    const pending = thorCall({ action: 'projects_list', args: {}, token: 'tok', fetch: fetchImpl });
    const out = await settles(pending.then(() => 'resolved', (e) => e), 20000);
    expect(out).not.toBe(HUNG);
    expect(out.status).toBe(504);
  }, 25000);
});
