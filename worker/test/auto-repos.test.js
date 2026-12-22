// The auto_repos store and the "auto on|off" command for the GitHub App review bot (ADR 0102). D1 is the in-memory
// fake; fetch is mocked for the installation token and the permission read. Nothing here calls GitHub.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createCatalog } from '../src/catalog.js';
import { getAutoRepo, setAutoRepo } from '../src/auto-repos.js';
import { handleWebhook } from '../src/adapters/github-app.js';
import { handle } from '../src/index.js';
import { createFakeD1 } from './fake-d1.js';

const REPO = 'flisk-sh/chat';
const INSTALL_TOKEN = 'ghs_auto_test_token';
const SECRET = 'whsec_auto_test_secret';
const URL_PATH = 'https://connectors.flisk.si/webhooks/github-app';
const catalog = createCatalog({ 'github-app': JSON.parse(readFileSync(new URL('../../connectors/github-app.json', import.meta.url), 'utf8')) });

// Mocks GitHub: the token endpoint, and the permission for the sender. Any other request fails the test.
function stub(permission) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const key = `${init.method || 'GET'} ${u.pathname}`;
    calls.push(key);
    if (key === 'POST /app/installations/77/access_tokens') return Response.json({ token: INSTALL_TOKEN });
    if (key === `GET /repos/${REPO}/collaborators/alice/permission`) {
      return permission === 'none' ? new Response('', { status: 404 }) : Response.json({ permission });
    }
    throw new Error(`unexpected ${key}`);
  };
  return { fetch, calls };
}

async function appEnv() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  return { GITHUB_APP_ID: '12345', GITHUB_APP_KEY: `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----` };
}

const comment = (body) => ({
  action: 'created',
  installation: { id: 77 },
  repository: { full_name: REPO, private: false },
  issue: { number: 12, state: 'open', pull_request: { url: 'x' } },
  comment: { body, user: { login: 'alice', type: 'User' } },
});
const pr = (over = {}) => ({ action: 'opened', installation: { id: 77 }, repository: { full_name: REPO, private: false }, number: 12, pull_request: { number: 12 }, ...over });
const hook = (env, fetch, payload, event = 'issue_comment') => handleWebhook({ event, payload, env, fetchImpl: fetch, db: env.DB });

describe('auto_repos store', () => {
  test('a repo is off until set on; set on stores who asked; set off removes it', async () => {
    const db = createFakeD1();
    expect(await getAutoRepo(db, REPO)).toBeNull();
    await setAutoRepo(db, { repo: REPO, login: 'alice', on: true, now: new Date('2026-12-01T00:00:00Z') });
    expect(await getAutoRepo(db, REPO)).toEqual({ repo: REPO, login: 'alice', updated: '2026-12-01T00:00:00.000Z' });
    await setAutoRepo(db, { repo: REPO, login: 'bob', on: true, now: new Date('2026-12-02T00:00:00Z') });
    expect(await getAutoRepo(db, REPO)).toEqual({ repo: REPO, login: 'bob', updated: '2026-12-02T00:00:00.000Z' });
    await setAutoRepo(db, { repo: REPO, login: 'bob', on: false });
    expect(await getAutoRepo(db, REPO)).toBeNull();
  });

  test('the migration creates the same columns as chat auto_repos', () => {
    const cols = createFakeD1().raw.query('PRAGMA table_info(auto_repos)').all().map((c) => `${c.name}:${c.type}:${c.notnull}:${c.pk}`);
    expect(cols).toEqual(['repo:TEXT:0:1', 'login:TEXT:1:0', 'updated:TEXT:1:0', 'github_id:INTEGER:0:0']);
  });
});

describe('"auto on" and "auto off" from a comment', () => {
  test('a maintainer turns automatic reviews on and the repo flag is stored', async () => {
    const db = createFakeD1();
    const s = stub('maintain');
    const out = await hook({ ...(await appEnv()), DB: db }, s.fetch, comment('@flisk-chat auto on'));
    expect(out).toEqual({ auto: 'on', repo: REPO, sender: 'alice' });
    expect((await getAutoRepo(db, REPO))?.login).toBe('alice');
    expect(s.calls).toEqual(['POST /app/installations/77/access_tokens', `GET /repos/${REPO}/collaborators/alice/permission`]);
  });

  test('the sender\'s GitHub id from the delivery is stored with the login', async () => {
    const db = createFakeD1();
    const delivery = comment('@flisk-chat auto on');
    delivery.comment.user.id = 42;
    await hook({ ...(await appEnv()), DB: db }, stub('admin').fetch, delivery);
    expect(db.raw.query('SELECT github_id FROM auto_repos').get().github_id).toBe(42);
  });

  test('an admin turns automatic reviews off and the flag is removed', async () => {
    const db = createFakeD1();
    await setAutoRepo(db, { repo: REPO, login: 'alice', on: true });
    const out = await hook({ ...(await appEnv()), DB: db }, stub('admin').fetch, comment('@Flisk-Chat  AUTO   OFF'));
    expect(out).toEqual({ auto: 'off', repo: REPO, sender: 'alice' });
    expect(await getAutoRepo(db, REPO)).toBeNull();
  });

  test('a writer (not maintain or admin) is refused and the flag is not changed', async () => {
    for (const permission of ['write', 'read', 'none']) {
      const db = createFakeD1();
      const out = await hook({ ...(await appEnv()), DB: db }, stub(permission).fetch, comment('@flisk-chat auto on'));
      expect(out).toEqual({ ignored: 'auto needs admin or maintain' });
      expect(await getAutoRepo(db, REPO)).toBeNull();
    }
  });

  test('a writer cannot turn automatic reviews off either', async () => {
    const db = createFakeD1();
    await setAutoRepo(db, { repo: REPO, login: 'owner', on: true });
    const out = await hook({ ...(await appEnv()), DB: db }, stub('write').fetch, comment('@flisk-chat auto off'));
    expect(out).toEqual({ ignored: 'auto needs admin or maintain' });
    expect((await getAutoRepo(db, REPO))?.login).toBe('owner');
  });

  test('without the D1 binding the command is ignored before any network call', async () => {
    const s = stub('admin');
    const out = await handleWebhook({ event: 'issue_comment', payload: comment('@flisk-chat auto on'), env: await appEnv(), fetchImpl: s.fetch });
    expect(out).toEqual({ ignored: 'auto_repos store is not bound' });
    expect(s.calls.length).toBe(0);
  });
});

describe('pull_request events while auto is on', () => {
  test('returns queued:false with the ADR reason and posts nothing', async () => {
    const db = createFakeD1();
    await setAutoRepo(db, { repo: REPO, login: 'alice', on: true });
    const s = stub('admin');
    const out = await hook({ ...(await appEnv()), DB: db }, s.fetch, pr(), 'pull_request');
    expect(out).toEqual({ queued: false, reason: 'auto posting waits for the ruling in ADR 0102', repo: REPO });
    expect(s.calls.length).toBe(0);
  });

  test('with auto off the event is ignored, and other actions are not handled', async () => {
    const db = createFakeD1();
    const env = { ...(await appEnv()), DB: db };
    expect(await hook(env, stub('admin').fetch, pr(), 'pull_request')).toEqual({ ignored: 'auto is off for this repo' });
    expect(await hook(env, stub('admin').fetch, pr({ action: 'closed' }), 'pull_request')).toEqual({ ignored: 'event not handled' });
  });
});

describe('through the webhook route', () => {
  test('DB reaches the handler: auto on is stored, and a later pull request is queued:false (202)', async () => {
    const db = createFakeD1();
    const env = { ...(await appEnv()), DB: db, GITHUB_APP_ENABLED: '1', GITHUB_APP_WEBHOOK_SECRET: SECRET };
    const sign = async (body) => {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return `sha256=${[...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    };
    const send = async (event, payload, fetch) => {
      const body = JSON.stringify(payload);
      const req = new Request(URL_PATH, { method: 'POST', headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-hub-signature-256': await sign(body) }, body });
      return handle(req, env, { now: () => 1_800_000_000, catalog, fetch });
    };
    const on = await send('issue_comment', comment('@flisk-chat auto on'), stub('maintain').fetch);
    expect(on.status).toBe(202);
    expect(await on.json()).toEqual({ auto: 'on', repo: REPO, sender: 'alice' });
    const queued = await send('pull_request', pr(), stub('maintain').fetch);
    expect(queued.status).toBe(202);
    expect(await queued.json()).toEqual({ queued: false, reason: 'auto posting waits for the ruling in ADR 0102', repo: REPO });
  });
});
