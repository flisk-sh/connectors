// Upstream calls outside the MCP run have a deadline too: the OAuth token endpoint and fleet. A fetch that never answers
// and ignores its signal is answered 504 in bounded time, never a hang.
import { describe, expect, test } from 'bun:test';
import { call } from '../src/adapters/fleet-computers.js';
import { exchangeCode } from '../src/oauth.js';

const HUNG = 'HUNG';
const settles = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(() => r(HUNG), ms))]);
// A fetch that never answers and ignores its signal.
const neverFetch = () => new Promise(() => {});

describe('the OAuth token endpoint has a deadline', () => {
  const desc = { name: 'probe', oauth: { token: 'https://auth.example/token', redirect: 'https://x.flisk.si/cb', client: 'c' } };

  test('a token endpoint that never answers is a 504 in bounded time, not a hang', async () => {
    const out = await settles(
      exchangeCode(desc, { fetchImpl: neverFetch, code: 'code', verifier: 'v', timeoutMs: 200 }).then(
        () => 'resolved',
        (e) => e,
      ),
      5000,
    );
    expect(out).not.toBe(HUNG);
    expect(out).toMatchObject({ status: 504 });
  });
});

describe('fleet has a deadline even when the fetch ignores its signal', () => {
  test('pod_list with fleet never answering is a 504 in bounded time, not a hang', async () => {
    const out = await settles(
      call({
        action: 'pod_list',
        args: {},
        env: { FLEET_SERVICE_SECRET: 'fleet-secret-for-tests' },
        fetch: neverFetch,
        login: 'alice',
        timeoutMs: 200,
      }).then(
        () => 'resolved',
        (e) => e,
      ),
      5000,
    );
    expect(out).not.toBe(HUNG);
    expect(out).toMatchObject({ status: 504 });
  });
});
