// A person downloads or deletes what connectors keeps about them, asked by account.flisk.si (ADR 0136).
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { ENV as BASE, NOW } from './support.js';
import { createFakeD1 } from './fake-d1.js';
import { FLEET_KEY_ENV } from './fleet-key.js';
import { pair } from './signing-key.js';
import { defaultDeps, handle } from '../src/index.js';
import { saveGrant } from '../src/vault.js';
import { signServiceJwt } from '../src/service-jwt.js';

const KID = '202612221642';
const account = await pair();
const ORIGIN = 'https://connectors.flisk.si';
const ALICE = { login: 'alice', githubId: 42 };
const ENV = { ...BASE, ...FLEET_KEY_ENV, PUBLIC_ORIGIN: ORIGIN, [`FS1_PUB_ACCOUNT_${KID}`]: account.pub };
const iso = (s) => new Date(s * 1000).toISOString();

const quiet = [];
beforeEach(() => quiet.push(...['log', 'warn', 'error'].map((m) => spyOn(console, m).mockImplementation(() => {}))));
afterEach(() => quiet.splice(0).forEach((s) => s.mockRestore()));

// The world outside: fleet, GitHub and the companies people connected. answers: a piece of the address -> an answer.
function world(answers = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: String(init.body ?? '') });
    const key = Object.keys(answers).find((k) => String(url).includes(k));
    if (!key) return Response.json({});
    const answer = answers[key];
    if (answer instanceof Error) throw answer;
    return typeof answer === 'number' ? Response.json({}, { status: answer }) : Response.json(answer);
  };
  return { fetch, calls };
}

async function start(answers) {
  const db = createFakeD1();
  const out = world(answers);
  const deps = { ...defaultDeps(), fetch: out.fetch, now: () => NOW };
  const ask = async (method, { who = ALICE, key = account.priv, iss = 'account', action, path = '/person-data', why = 'person', token, env = ENV } = {}) => {
    const jwt = token ?? await signServiceJwt({ iss, kid: KID, aud: ORIGIN, ...who, action: action ?? (method === 'GET' ? 'person_read' : 'person_delete'), why }, key, NOW);
    return handle(new Request(ORIGIN + path, { method, headers: { authorization: `Bearer ${jwt}` } }), { ...env, DB: db }, deps);
  };
  return { db, ask, calls: out.calls, deps };
}

// Something in every table. id null: rows from before connectors kept the GitHub id.
async function fill(db, login, id, { at = NOW - 5000 } = {}) {
  for (const name of ['google-drive', 'slack', 'github']) await saveGrant(db, ENV, login, name, { access: `${login}-${name}-secret`, refresh: name === 'slack' ? '' : `${login}-${name}-refresh`, expires: null }, at, id);
  const run = (sql, ...args) => db.raw.query(sql).run(...args);
  run("INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created, status, summary, github_id) VALUES (?, ?, 'chat', 'slack', 'send', '{\"text\":\"PRIVATE-ARGS\"}', 'h', ?, 'done', 'Send a message', ?)", `p-${login}`, login, at, id);
  run('INSERT INTO fleet_pods (id, login, url, created, until, github_id) VALUES (?, ?, NULL, ?, ?, ?)', `pod-${login}~POD-SECRET`, login, iso(at), iso(at), id);
  run('INSERT INTO auto_repos (repo, login, updated, github_id) VALUES (?, ?, ?, ?)', `${login}/repo`, login, iso(at), id);
  if (id === null) return;
  run("INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES (?, ?, ?, 'Claude', '[\"slack\"]', ?)", `agent-${login}`, login, id, at);
  run("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'refresh', ?, ?)", `refresh-hash-${login}`, `agent-${login}`, NOW + 999);
  run("INSERT INTO agent_tokens (hash, kind, conn_id, expires, data) VALUES (?, 'code', NULL, ?, ?)", `code-hash-${login}`, NOW + 99, JSON.stringify({ login, id }));
  run("INSERT INTO agent_calls (at, conn_id, connector, action, code) VALUES (?, ?, 'slack', 'send', 200)", at, `agent-${login}`);
  run('INSERT INTO github_id_checked (login, tried, done) VALUES (?, ?, 1)', login, at);
}
const TABLES = ['grants', 'pending', 'fleet_pods', 'auto_repos', 'agent_connections', 'agent_tokens', 'agent_calls', 'github_id_checked'];
const dump = (db) => Object.fromEntries(TABLES.map((t) => [t, db.raw.query(`SELECT * FROM ${t} ORDER BY 1, 2`).all()]));
const OK = { 'slack.com/api/auth.revoke': { ok: true, revoked: true } };

test('a download holds everything of this person, nothing of another, and no secret', async () => {
  const { db, ask } = await start();
  await fill(db, 'alice', 42);
  await fill(db, 'bob', 7);
  const res = await ask('GET');
  expect(res.status).toBe(200);
  const text = await res.text();
  const { service, data } = JSON.parse(text);
  expect(service).toBe('connectors');
  expect(data.connections.map((c) => c.status)).toEqual(['ok', 'ok', 'ok']);
  expect(data.changes_you_were_asked_about[0]).toMatchObject({ connector: 'slack', action: 'send', summary: 'Send a message' });
  expect(data.computers[0].id).toBe('pod-alice');
  expect(data.automatic_reviews[0].repo).toBe('alice/repo');
  expect(data.agents).toMatchObject([{ name: 'Claude', connectors: ['slack'], calls: [{ connector: 'slack', action: 'send', code: 200 }] }]);
  for (const never of ['bob', 'secret', 'SECRET', 'PRIVATE-ARGS', 'hash', 'v1.', 'conn_id']) expect(text).not.toContain(never);
});

test('a deletion stops the computers, ends access elsewhere, deletes every row, and touches nobody else', async () => {
  const { db, ask, calls } = await start(OK);
  await fill(db, 'bob', 7);
  const bob = dump(db);
  await fill(db, 'alice', 42);
  const res = await ask('DELETE');
  expect(res.status).toBe(200);
  const { status, stays } = await res.json();
  expect(status).toBe('completed');
  expect(dump(db)).toEqual(bob);
  expect(calls[0]).toMatchObject({ method: 'DELETE' });
  expect(calls[0].url).toContain('fleet.flisk.si/v1/pods/pod-alice');
  const google = calls.find((c) => c.url === 'https://oauth2.googleapis.com/revoke');
  expect(new URLSearchParams(google.body).get('token')).toBe('alice-google-drive-refresh');
  expect(new URLSearchParams(calls.find((c) => c.url.includes('slack.com')).body).get('token')).toBe('alice-slack-secret');
  // GitHub takes access back only with a client secret, so the person does it there.
  const what = stays.map((s) => s.what).join('\n');
  expect(what).toContain('GitHub account');
  expect(what).toContain('The Flisk app on your GitHub repositories');
  expect(what).not.toContain('Google');
  expect(what).not.toContain('Slack');
  expect((await ask('DELETE')).status).toBe(200); // again, without harm
});

test('a company that does not end the access is named, and the deletion still finishes', async () => {
  const { db, ask } = await start({ 'oauth2.googleapis.com': new Error('no answer'), 'slack.com': { ok: false } });
  await fill(db, 'alice', 42);
  const { status, stays } = await (await ask('DELETE')).json();
  expect(status).toBe('completed');
  expect(stays.map((s) => s.what).join('\n')).toMatch(/Google Drive[\s\S]*Slack/);
  expect(dump(db).grants).toEqual([]);
});

test('a computer that cannot be stopped: nothing is deleted and nothing is ended elsewhere', async () => {
  for (const answer of [500, new Error('no network')]) {
    const { db, ask, calls } = await start({ 'fleet.flisk.si': answer });
    await fill(db, 'alice', 42);
    const before = dump(db);
    expect((await ask('DELETE')).status).toBe(502);
    expect(dump(db)).toEqual(before);
    expect(calls.every((c) => c.url.includes('fleet.flisk.si'))).toBe(true);
  }
});

test('an approved change that runs now makes it wait; one that died does not', async () => {
  const { db, ask } = await start(OK);
  await fill(db, 'alice', 42, { at: NOW - 60 });
  db.raw.query("UPDATE pending SET status = 'running'").run();
  expect((await (await ask('DELETE')).json()).status).toBe('in_progress');
  expect(dump(db).grants.length).toBe(3);
  db.raw.query('UPDATE pending SET created = ?').run(NOW - 5000);
  expect((await (await ask('DELETE')).json()).status).toBe('completed');
});

test('old rows without an id: taken when GitHub says they are this person\'s, else the call fails', async () => {
  const github = (id, created) => ({ ...OK, 'api.github.com/users/alice': { id, type: 'User', created_at: iso(created) } });
  const good = await start(github(42, NOW - 1e6));
  await fill(good.db, 'alice', null);
  expect((await (await good.ask('GET')).json()).data.connections.length).toBe(3);
  expect((await (await good.ask('DELETE')).json()).status).toBe('completed');
  expect(dump(good.db).grants).toEqual([]);
  // Another account, one newer than the rows, and a GitHub that does not answer.
  for (const answers of [github(43, NOW - 1e6), github(42, NOW - 10), { 'api.github.com': 403 }]) {
    const { db, ask } = await start(answers);
    await fill(db, 'alice', null);
    const before = dump(db);
    expect((await ask('GET')).status).toBe(502);
    expect((await ask('DELETE')).status).toBe(502);
    expect(dump(db)).toEqual(before);
  }
});

test('only account gets in, with the right action, for one use, and at most 20 people an hour', async () => {
  const { db, ask, deps } = await start(OK);
  await fill(db, 'alice', 42);
  const before = dump(db);
  const other = await pair();
  expect((await handle(new Request(`${ORIGIN}/person-data`), { ...ENV, DB: db }, deps)).status).toBe(401);
  const many = async () => (await handle(new Request(`${ORIGIN}/person-data?check=limit`), { ...ENV, DB: db }, deps)).json();
  expect(await many()).toEqual({ service: 'connectors', many: false });
  for (const bad of [{ key: other.priv }, { iss: 'chat' }, { action: 'person_read' }, { why: 'approved' }]) expect((await ask('DELETE', bad)).status).toBe(401);
  expect((await ask('DELETE', { who: { login: 'alice' } })).status).toBe(403);
  expect(dump(db)).toEqual(before);

  const token = await signServiceJwt({ iss: 'account', kid: KID, aud: ORIGIN, login: 'zed', githubId: 99, action: 'person_delete', why: 'person' }, account.priv, NOW);
  expect((await ask('DELETE', { token })).status).toBe(200);
  expect((await ask('DELETE', { token })).status).toBe(401);
  for (let i = 1; i < 20; i++) expect((await ask('DELETE', { who: { login: `u${i}`, githubId: 1000 + i } })).status).toBe(200);
  expect((await ask('DELETE')).status).toBe(429);
  expect(await many()).toEqual({ service: 'connectors', many: true }); // what GEL asks, to tell the owner
  expect(dump(db)).toEqual(before);
});

test('flisk-sh/secrets can test a new key of account, and nobody else passes', async () => {
  const { ask } = await start();
  const check = (over) => ask('GET', { path: '/fs1/check', action: 'check', why: 'cleanup', ...over });
  expect((await check()).status).toBe(204);
  expect((await check({ key: (await pair()).priv })).status).toBe(401);
  expect((await check({ iss: 'chat' })).status).toBe(401);
});

test('many computers are stopped in rounds, and nothing else is deleted before the last one', async () => {
  const { db, ask, calls } = await start(OK);
  await fill(db, 'alice', 42);
  for (let i = 0; i < 34; i++) db.raw.query('INSERT INTO fleet_pods (id, login, created, until, github_id) VALUES (?, ?, ?, ?, 42)').run(`n${i}`, 'alice', iso(NOW), iso(NOW));
  expect((await (await ask('DELETE')).json()).status).toBe('in_progress');
  expect(calls.length).toBe(30);
  expect(dump(db).grants.length).toBe(3);
  expect((await (await ask('DELETE')).json()).status).toBe('completed');
  expect(dump(db).fleet_pods).toEqual([]);
});
