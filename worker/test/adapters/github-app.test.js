// The GitHub App adapter with a stubbed fetch: the webhook signature check, the App JWT (checked with the public key),
// the installation token, and the two write actions. Keys are generated per run; nothing secret is in this file.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { call, installationToken, verifySignature } from '../../src/adapters/github-app.js';

const CATALOG = JSON.parse(readFileSync(new URL('../../../connectors/github-app.json', import.meta.url), 'utf8'));
const INSTALL_TOKEN = 'ghs_installation_test_token';

// A fresh RSA key for the App, as PKCS#8 PEM (what GITHUB_APP_KEY holds, base64 of the PEM body).
async function appKey() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
  return { env: { GITHUB_APP_ID: '12345', GITHUB_APP_KEY: pem }, publicKey: pair.publicKey };
}

function stub(handlers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || 'GET';
    calls.push({ method, url: u, init });
    const h = handlers[`${method} ${u.pathname}`];
    if (!h) throw new Error(`unexpected ${method} ${u.pathname}`);
    const out = h(u, init);
    return new Response(out.body === undefined ? '' : JSON.stringify(out.body), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

const hmacHeader = async (secret, body) => {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hex = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256=${hex}`;
};

describe('verifySignature', () => {
  test('accepts the signature GitHub would send, and refuses anything else', async () => {
    const body = '{"action":"opened"}';
    const good = await hmacHeader('whsec', body);
    expect(await verifySignature('whsec', body, good)).toBe(true);
    expect(await verifySignature('other', body, good)).toBe(false);
    expect(await verifySignature('whsec', body + ' ', good)).toBe(false);
    expect(await verifySignature('whsec', body, undefined)).toBe(false);
    expect(await verifySignature('whsec', body, 'sha256=abc')).toBe(false);
    expect(await verifySignature('', body, good)).toBe(false);
  });
});

describe('installationToken', () => {
  test('signs an App JWT with the private key and asks GitHub for the installation token', async () => {
    const { env, publicKey } = await appKey();
    const s = stub({ 'POST /app/installations/77/access_tokens': () => ({ body: { token: INSTALL_TOKEN } }) });
    expect(await installationToken(env, 77, s.fetch)).toBe(INSTALL_TOKEN);
    const auth = s.calls[0].init.headers.authorization;
    expect(auth.startsWith('Bearer ')).toBe(true);
    const [head, payload, sig] = auth.slice(7).split('.');
    const ok = await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, publicKey, Uint8Array.from(atob(sig.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)), new TextEncoder().encode(`${head}.${payload}`));
    expect(ok).toBe(true);
    expect(JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).iss).toBe('12345');
  });

  test('a refused installation is an error and no token is made up', async () => {
    const { env } = await appKey();
    const s = stub({ 'POST /app/installations/77/access_tokens': () => ({ status: 403 }) });
    await expect(installationToken(env, 77, s.fetch)).rejects.toThrow(/answered 403/);
  });

  test('a missing App id or key is refused before any request', async () => {
    const s = stub({});
    await expect(installationToken({}, 77, s.fetch)).rejects.toThrow(/not configured/);
    expect(s.calls.length).toBe(0);
  });
});

describe('post_pr_review', () => {
  test('happy path: an installation token, then the review with the event and body', async () => {
    const { env } = await appKey();
    const s = stub({
      'POST /app/installations/77/access_tokens': () => ({ body: { token: INSTALL_TOKEN } }),
      'POST /repos/flisk-sh/chat/pulls/12/reviews': () => ({ body: { id: 501, html_url: 'https://github.com/flisk-sh/chat/pull/12#pullrequestreview-501' } }),
    });
    const out = await call({ action: 'post_pr_review', args: { installation: 77, repo: 'flisk-sh/chat', number: 12, event: 'COMMENT', body: 'Looks fine' }, env, fetch: s.fetch });
    expect(out).toEqual({ id: 501, url: 'https://github.com/flisk-sh/chat/pull/12#pullrequestreview-501', event: 'COMMENT' });
    const post = s.calls[1];
    expect(post.init.headers.authorization).toBe(`Bearer ${INSTALL_TOKEN}`);
    expect(JSON.parse(post.init.body)).toEqual({ event: 'COMMENT', body: 'Looks fine' });
  });

  test('upstream rejection (422) is an error, and a refused write is never retried', async () => {
    const { env } = await appKey();
    const s = stub({
      'POST /app/installations/77/access_tokens': () => ({ body: { token: INSTALL_TOKEN } }),
      'POST /repos/a/b/pulls/1/reviews': () => ({ status: 422 }),
    });
    await expect(call({ action: 'post_pr_review', args: { installation: 77, repo: 'a/b', number: 1, event: 'APPROVE', body: 'ok' }, env, fetch: s.fetch })).rejects.toThrow(/answered 422/);
    expect(s.calls.filter((c) => c.url.pathname.endsWith('/reviews')).length).toBe(1);
  });

  test('a bad event, empty body, bad repo or bad installation is refused 400 before any request', async () => {
    const { env } = await appKey();
    const s = stub({});
    const base = { installation: 77, repo: 'a/b', number: 1, event: 'COMMENT', body: 'hi' };
    await expect(call({ action: 'post_pr_review', args: { ...base, event: 'MERGE' }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'post_pr_review', args: { ...base, body: '   ' }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'post_pr_review', args: { ...base, body: 'x'.repeat(65537) }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'post_pr_review', args: { ...base, repo: '../x' }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'post_pr_review', args: { ...base, installation: 0 }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });
});

describe('post_pr_comment', () => {
  test('happy path: posts the comment on the issue thread', async () => {
    const { env } = await appKey();
    const s = stub({
      'POST /app/installations/9/access_tokens': () => ({ body: { token: INSTALL_TOKEN } }),
      'POST /repos/a/b/issues/3/comments': () => ({ body: { id: 88, html_url: 'https://github.com/a/b/pull/3#issuecomment-88' } }),
    });
    const out = await call({ action: 'post_pr_comment', args: { installation: '9', repo: 'a/b', number: '3', body: 'Thanks' }, env, fetch: s.fetch });
    expect(out).toEqual({ id: 88, url: 'https://github.com/a/b/pull/3#issuecomment-88' });
    expect(JSON.parse(s.calls[1].init.body)).toEqual({ body: 'Thanks' });
  });

  test('upstream error is an error; an empty body is refused 400', async () => {
    const { env } = await appKey();
    const s = stub({
      'POST /app/installations/9/access_tokens': () => ({ body: { token: INSTALL_TOKEN } }),
      'POST /repos/a/b/issues/3/comments': () => ({ status: 500 }),
    });
    await expect(call({ action: 'post_pr_comment', args: { installation: 9, repo: 'a/b', number: 3, body: 'x' }, env, fetch: s.fetch })).rejects.toThrow(/answered 500/);
    await expect(call({ action: 'post_pr_comment', args: { installation: 9, repo: 'a/b', number: 3, body: '' }, env, fetch: stub({}).fetch })).rejects.toMatchObject({ status: 400 });
  });
});

describe('catalog', () => {
  test('the App is a platform connector: env names only, reads are reads, and the two writes wait for approval', () => {
    expect(CATALOG.kind).toBe('platform');
    expect(CATALOG.platformEnv).toEqual(['GITHUB_APP_ID', 'GITHUB_APP_KEY']);
    expect(CATALOG.oauth).toBeUndefined();
    expect(CATALOG.capabilities.map((c) => [c.id, c.access])).toEqual([
      ['get_pr_diff', 'read'],
      ['get_collaborator_permission', 'read'],
      ['post_pr_review', 'write'],
      ['post_pr_comment', 'write'],
    ]);
    expect(JSON.stringify(CATALOG)).not.toMatch(/BEGIN PRIVATE|ghs_|whsec_/);
  });

  test('an unknown action is refused 400', async () => {
    await expect(call({ action: 'merge_pr', args: {}, env: {}, fetch: stub({}).fetch })).rejects.toMatchObject({ status: 400 });
  });
});
