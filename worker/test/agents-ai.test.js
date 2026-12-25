// ADR 0156: an app on the person's own computer gets the person's own Flisk AI key when they tick it, and ending it revokes the key.
import { describe, expect, test } from 'bun:test';
import { ENV, NOW, URL_BASE, harness } from './support.js';
import { sha256b64 } from '../src/agents.js';
import { FLISK_AI, KEY_NAME, startAiKeyCleanup } from '../src/agents-ai.js';
import { bytesToB64url, encodeUtf8 } from '../src/base64url.js';
import { verifyServiceJwt } from '../src/service-jwt.js';
import { pair } from './signing-key.js';

const KID = '202612251200';
const signing = await pair();
const ON = { ...ENV, AGENTS_ENABLED: '1', [`FS1_KEY_${KID}`]: signing.priv };
const HERE = 'http://127.0.0.1:4567/callback';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(43);
const challenge = await sha256b64(verifier);

const loginKey = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const loginPublic = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', loginKey.publicKey)));
async function loginToken() {
  const body = bytesToB64url(encodeUtf8(JSON.stringify({ login: 'alice', id: 42, aud: URL_BASE, exp: NOW + 60 })));
  return `${body}.${bytesToB64url(new Uint8Array(await crypto.subtle.sign('Ed25519', loginKey.privateKey, encodeUtf8(body))))}`;
}

// Stands in for inference.flisk.si: checks each call the way it does, with the same caller list.
function inference() {
  const state = { keys: new Map(), names: [], status: null, n: 0 };
  const callers = { connectors: { actions: ['key_create', 'key_revoke'], why: ['person', 'cleanup'], keys: { [KID]: signing.pub } } };
  const answer = (status, body) => new Response(JSON.stringify(body), { status });
  state.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/key')) return new Response(loginPublic);
    const { origin, pathname } = new URL(url);
    if (origin !== 'https://inference.flisk.si') throw new Error('no network');
    const action = init.method === 'POST' ? 'key_create' : 'key_revoke';
    const who = await verifyServiceJwt(init.headers.authorization.slice(7), { callers, aud: origin, action, now: Date.now() / 1000 });
    if (state.status) return answer(state.status, { error: 'no' });
    if (action === 'key_create') {
      const id = `a${++state.n}`;
      await state.onCreate?.();
      state.keys.set(id, who.githubId);
      state.names.push(JSON.parse(init.body).name);
      return answer(201, { id, key: `fi-secret-${id}` });
    }
    const id = pathname.split('/').pop();
    if (state.keys.get(id) !== who.githubId) return answer(404, { error: 'no such key' });
    state.keys.delete(id);
    return answer(200, { ok: true });
  };
  return state;
}

function setup() {
  const ai = inference();
  return { ai, h: harness({ fetch: ai.fetch, now: () => NOW }) };
}
const form = (path, fields, headers = {}) =>
  new Request(URL_BASE + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) });

async function atPage(h, { redirect = HERE, connectors = FLISK_AI, env = ON } = {}) {
  const { client_id } = await (await h.post('/agent/register', { redirect_uris: [redirect] }, { env })).json();
  const q = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'st', ...(connectors && { connectors }) });
  const auth = await h.get(`/agent/authorize?${q}`, { env });
  const res = await h.send(form('/agent/return', { flisk_token: await loginToken() }, { cookie: auth.headers.get('set-cookie').split(';')[0] }), env);
  const html = await res.text();
  return { client_id, status: res.status, location: res.headers.get('location'), html, nonce: html.match(/name="nonce" value="([^"]+)"/)?.[1], cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const allow = (h, c, ticks) => h.send(form('/agent/consent', new URLSearchParams([['nonce', c.nonce], ['decision', 'allow'], ...ticks.map((t) => ['c', t])]), { cookie: c.cookie }), ON);
const exchange = (h, c, code) => h.send(form('/agent/token', { grant_type: 'authorization_code', code, redirect_uri: HERE, client_id: c.client_id, code_verifier: verifier }), ON);
async function signIn(h, options) {
  const c = await atPage(h, options);
  const code = new URL((await allow(h, c, [FLISK_AI])).headers.get('location')).searchParams.get('code');
  const res = await exchange(h, c, code);
  return { c, code, res, body: await res.json() };
}
const revoke = (h, token) => h.send(form('/agent/revoke', { token }), ON);
const dump = async (h) => JSON.stringify([
  (await h.db.prepare('SELECT * FROM agent_connections').all()).results,
  (await h.db.prepare('SELECT * FROM agent_tokens').all()).results,
]);

describe('who is offered Flisk AI', () => {
  test('an app on this computer that asks for it, not ticked in advance', async () => {
    const { h } = setup();
    const { html } = await atPage(h);
    expect(html).toContain(`value="${FLISK_AI}"`);
    expect(html).toContain('gets its own key');
    expect(html).not.toMatch(/checked/i);
    expect(html).not.toMatch(/connectors you tick|A change waits/);
    expect((await atPage(h, { connectors: `maps,${FLISK_AI}` })).html).toContain('A change waits');
  });

  test('not an app that did not ask, not Claude, and not without a signing key', async () => {
    const { h } = setup();
    expect((await atPage(h, { connectors: null })).html).not.toContain(FLISK_AI);
    const claude = await atPage(h, { redirect: CLAUDE });
    expect([claude.status, new URL(claude.location).searchParams.get('error')]).toEqual([302, 'invalid_scope']);
    expect((await atPage(h, { env: { ...ENV, AGENTS_ENABLED: '1' } })).status).toBe(302);
  });

  test('a hand-made form cannot add it', async () => {
    const { h, ai } = setup();
    const c = await atPage(h, { connectors: 'maps' });
    expect((await allow(h, c, [FLISK_AI])).status).toBe(400);
    expect(ai.keys.size).toBe(0);
  });
});

describe('the key', () => {
  test('is made for the person who signed in, comes once in the token answer, and is not stored', async () => {
    const { h, ai } = setup();
    const { c, res, body } = await signIn(h);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ login: 'alice', flisk_ai_key: 'fi-secret-a1' });
    expect([...ai.keys]).toEqual([['a1', 42]]);
    expect(ai.names).toEqual([KEY_NAME]);
    expect(await dump(h)).not.toContain('fi-secret');
    const again = await h.send(form('/agent/token', { grant_type: 'refresh_token', refresh_token: body.refresh_token, client_id: c.client_id }), ON);
    expect((await again.json()).flisk_ai_key).toBeUndefined();
    expect(ai.keys.size).toBe(1);
  });

  test('is not made when only a connector was ticked', async () => {
    const { h, ai } = setup();
    const c = await atPage(h, { connectors: `maps,${FLISK_AI}` });
    const code = new URL((await allow(h, c, ['maps'])).headers.get('location')).searchParams.get('code');
    expect((await (await exchange(h, c, code)).json()).flisk_ai_key).toBeUndefined();
    expect(ai.keys.size).toBe(0);
  });

  test.each([[400, 400, 'key_limit'], [403, 400, 'access_denied'], [500, 503, 'temporarily_unavailable']])('inference answers %i: the app hears why, and no connection stays', async (status, got, error) => {
    const { h, ai } = setup();
    ai.status = status;
    const { res, body } = await signIn(h);
    expect([res.status, body.error]).toEqual([got, error]);
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_connections WHERE revoked_at IS NULL').first()).n).toBe(0);
  });
});

describe('ending the connection revokes the key', () => {
  test('signing out in the app', async () => {
    const { h, ai } = setup();
    const { body } = await signIn(h);
    expect((await revoke(h, body.refresh_token)).status).toBe(200);
    expect(ai.keys.size).toBe(0);
  });

  test('a code used twice', async () => {
    const { h, ai } = setup();
    const { c, code } = await signIn(h);
    expect((await exchange(h, c, code)).status).toBe(400);
    expect(ai.keys.size).toBe(0);
  });

  test('a connection that ends while its key is being made gets no key', async () => {
    const { h, ai } = setup();
    ai.onCreate = () => h.db.prepare('UPDATE agent_connections SET revoked_at = ?').bind(NOW).run();
    const { res, body } = await signIn(h);
    expect([res.status, body.error]).toEqual([400, 'invalid_grant']);
    expect(ai.keys.size).toBe(0);
  });

  test('when inference is down, the hourly cleanup does it later, and only for ended connections', async () => {
    const { h, ai } = setup();
    const gone = await signIn(h);
    await signIn(h);
    ai.status = 503;
    expect((await revoke(h, gone.body.access_token)).status).toBe(200);
    expect(ai.keys.size).toBe(2);
    ai.status = null;
    const jobs = [];
    const last = { hour: -1 };
    const run = () => startAiKeyCleanup({ ...ON, DB: h.db }, { waitUntil: (p) => jobs.push(p) }, ai.fetch, NOW * 1000, last);
    expect([run(), run()]).toEqual([true, false]);
    await Promise.all(jobs);
    expect([...ai.keys.keys()]).toEqual(['a2']);
    expect((await h.db.prepare('SELECT count(*) AS n FROM agent_connections WHERE revoked_at IS NOT NULL AND ai_key_id IS NOT NULL').first()).n).toBe(0);
  });
});
