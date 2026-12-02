// POST /webhooks/github-app: off by default, signature checked before anything is read, then the adapter's intake.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { handle } from '../src/index.js';
import { readFileSync } from 'node:fs';

const URL_PATH = 'https://connectors.flisk.si/webhooks/github-app';
const SECRET = 'whsec_test_secret_value';
const catalog = createCatalog({ 'github-app': JSON.parse(readFileSync(new URL('../../connectors/github-app.json', import.meta.url), 'utf8')) });

async function appEnv() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
  return { GITHUB_APP_ID: '12345', GITHUB_APP_KEY: pem };
}

const sign = async (secret, body) => {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hex = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256=${hex}`;
};

const payload = {
  action: 'created',
  installation: { id: 77 },
  repository: { full_name: 'flisk-sh/chat', private: true },
  issue: { number: 12, state: 'open', pull_request: { url: 'x' } },
  comment: { body: '@flisk-chat review', user: { login: 'alice', type: 'User' } },
};

// Records every outbound request. The token endpoint and the permission read are the only ones expected.
function fetchStub(permission = 'write') {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const key = `${init.method || 'GET'} ${u.pathname}`;
    calls.push(key);
    if (key === 'POST /app/installations/77/access_tokens') return Response.json({ token: 'ghs_t' });
    if (key === 'GET /repos/flisk-sh/chat/collaborators/alice/permission') return Response.json({ permission });
    throw new Error(`unexpected ${key}`);
  };
  return { fetch, calls };
}

async function post(env, { body = JSON.stringify(payload), event = 'issue_comment', signature, method = 'POST', fetch }) {
  const headers = { 'content-type': 'application/json', 'x-github-event': event };
  if (signature !== undefined) headers['x-hub-signature-256'] = signature;
  const req = new Request(URL_PATH, { method, headers, body: method === 'GET' ? undefined : body });
  return handle(req, env, { now: () => 1_800_000_000, catalog, fetch });
}

describe('off by default', () => {
  test('404 when GITHUB_APP_ENABLED is unset or not exactly "1", even with a good signature, and nothing is read', async () => {
    const body = JSON.stringify(payload);
    const sig = await sign(SECRET, body);
    for (const flag of [undefined, '', '0', 'true', 'yes']) {
      const env = { ...(await appEnv()), GITHUB_APP_WEBHOOK_SECRET: SECRET, ...(flag === undefined ? {} : { GITHUB_APP_ENABLED: flag }) };
      const f = fetchStub();
      const res = await post(env, { body, signature: sig, fetch: f.fetch });
      expect(res.status).toBe(404);
      expect(f.calls.length).toBe(0);
    }
  });

  test('GET is 405 once enabled', async () => {
    const env = { ...(await appEnv()), GITHUB_APP_ENABLED: '1', GITHUB_APP_WEBHOOK_SECRET: SECRET };
    expect((await post(env, { method: 'GET', fetch: fetchStub().fetch })).status).toBe(405);
  });
});

describe('signature (X-Hub-Signature-256)', () => {
  const body = JSON.stringify(payload);
  const enabled = async (over = {}) => ({ ...(await appEnv()), GITHUB_APP_ENABLED: '1', GITHUB_APP_WEBHOOK_SECRET: SECRET, ...over });

  test('a good signature is accepted', async () => {
    const res = await post(await enabled(), { body, signature: await sign(SECRET, body), fetch: fetchStub().fetch });
    expect(res.status).toBe(202);
  });

  test('a wrong secret, a changed body, a missing header and a malformed header are refused 401 before the adapter runs', async () => {
    const env = await enabled();
    const cases = [
      await sign('another-secret', body),
      await sign(SECRET, body + ' '),
      undefined,
      'sha1=' + 'a'.repeat(40),
      'sha256=ABC',
    ];
    for (const signature of cases) {
      const f = fetchStub();
      const res = await post(env, { body, signature, fetch: f.fetch });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'bad_signature' });
      expect(f.calls.length).toBe(0);
    }
  });

  test('no webhook secret configured means nothing verifies: 401', async () => {
    const env = { ...(await appEnv()), GITHUB_APP_ENABLED: '1' };
    const res = await post(env, { body, signature: await sign('some-key', body), fetch: fetchStub().fetch });
    expect(res.status).toBe(401);
  });
});

describe('dispatch to the github-app adapter', () => {
  const body = JSON.stringify(payload);
  const enabled = async () => ({ ...(await appEnv()), GITHUB_APP_ENABLED: '1', GITHUB_APP_WEBHOOK_SECRET: SECRET });

  test('a review command from a writer is handed to the adapter and answered 202 with the decision', async () => {
    const f = fetchStub('write');
    const res = await post(await enabled(), { body, signature: await sign(SECRET, body), fetch: f.fetch });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 'review', repo: 'flisk-sh/chat', number: 12, installation: 77, sender: 'alice', private: true, run: false });
    expect(f.calls).toEqual(['POST /app/installations/77/access_tokens', 'GET /repos/flisk-sh/chat/collaborators/alice/permission']);
  });

  test('a writer without the right permission is ignored, not an error', async () => {
    const f = fetchStub('read');
    const res = await post(await enabled(), { body, signature: await sign(SECRET, body), fetch: f.fetch });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ignored: 'no write access' });
  });

  test('other events and pings are ignored with no network call', async () => {
    const env = await enabled();
    for (const event of ['ping', 'pull_request', 'push']) {
      const f = fetchStub();
      const res = await post(env, { body, event, signature: await sign(SECRET, body), fetch: f.fetch });
      expect(await res.json()).toEqual({ ignored: 'event not handled' });
      expect(f.calls.length).toBe(0);
    }
  });

  test('bad JSON with a good signature is 400; an upstream failure is 502 without the upstream detail', async () => {
    const env = await enabled();
    const junk = '{nope';
    expect((await post(env, { body: junk, signature: await sign(SECRET, junk), fetch: fetchStub().fetch })).status).toBe(400);
    const failing = async () => new Response('down', { status: 500 });
    const res = await post(env, { body, signature: await sign(SECRET, body), fetch: failing });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream' });
  });
});
