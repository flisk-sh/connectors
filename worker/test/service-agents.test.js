// ADR 0170: platform.flisk.si reads a person's agents and waiting changes, and nothing else.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { ENV as BASE, NOW } from './support.js';
import { createFakeD1 } from './fake-d1.js';
import { pair } from './signing-key.js';
import { defaultDeps, handle } from '../src/index.js';
import { signServiceJwt } from '../src/service-jwt.js';

const KID = '202612271500';
const ORIGIN = 'https://connectors.flisk.si';
const platform = await pair();
const ENV = { ...BASE, PUBLIC_ORIGIN: ORIGIN, [`FS1_PUB_PLATFORM_${KID}`]: platform.pub };

const quiet = [];
beforeEach(() => quiet.push(...['log', 'warn'].map((m) => spyOn(console, m).mockImplementation(() => {}))));
afterEach(() => quiet.splice(0).forEach((s) => s.mockRestore()));

function start() {
  const db = createFakeD1();
  const run = (sql, ...args) => db.raw.query(sql).run(...args);
  const agent = (id, login, githubId, connectors, revoked = null) => run('INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created, last_used, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, login, githubId, 'Claude', JSON.stringify(connectors), NOW - 900, NOW - 60, revoked);
  const change = (id, login, githubId, app, created) => run("INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created, status, summary, github_id) VALUES (?, ?, ?, 'ship', 'deploy', '{\"x\":\"PRIVATE-ARGS\"}', 'h', ?, 'waiting', 'Deploy alice/shop', ?)", id, login, app, created, githubId);
  agent('mine', 'alice', 42, ['google-drive', 'analytics', 'analytics:others']);
  agent('ended', 'alice', 42, ['maps'], NOW - 5);
  agent('before', 'alice', 7, ['linear']); // whoever had the name before
  run("INSERT INTO agent_calls (at, conn_id, connector, action, code) VALUES (?, 'mine', 'google-drive', 'search', 200)", NOW - 60);
  // The agent only listed its connections, and it asked for a name that does not exist.
  run("INSERT INTO agent_calls (at, conn_id, connector, action, code) VALUES (?, 'mine', '-', 'list_connections', 200), (?, 'mine', 'a--b', 'x', 404)", NOW - 70, NOW - 80);
  change('p1', 'alice', 42, 'agent', NOW - 30);
  change('p2', 'alice', 42, 'agent', NOW - 700);
  change('p3', 'alice', 42, 'chat', NOW - 30);
  change('p4', 'alice', 7, 'agent', NOW - 30);
  const ask = async ({ path = '/service/agents', method = 'GET', headers = {}, env = ENV, ...over } = {}) => {
    const jwt = await signServiceJwt({ iss: 'platform', kid: KID, aud: ORIGIN, login: 'alice', githubId: 42, action: 'agent_list', why: 'person', ...over }, platform.priv, NOW);
    return handle(new Request(ORIGIN + path, { method, headers: { authorization: `Bearer ${jwt}`, ...headers } }), { ...env, DB: db }, { ...defaultDeps(), now: () => NOW });
  };
  return { ask };
}

test('platform reads this GitHub id, without ids, arguments or what somebody else had under the name', async () => {
  const res = await start().ask();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    agents: [{ name: 'Claude', connectors: ['Google Drive', 'Analytics'], created: NOW - 900, last_used: NOW - 60, calls_today: 3, recent: [
      { at: NOW - 60, connector: 'Google Drive', action: 'search', code: 200 },
      { at: NOW - 70, connector: null, action: 'list_connections', code: 200 },
      { at: NOW - 80, connector: 'A  B', action: 'x', code: 404 },
    ] }],
    waiting: [{ connector: 'Ship', summary: 'Deploy alice/shop', created: NOW - 30, expires: NOW + 570 }],
  });
});

test('everything else is refused', async () => {
  const { ask } = start();
  for (const over of [{ iss: 'chat' }, { action: 'agent_disconnect' }, { why: 'approved' }, { githubId: null }, { aud: 'https://fleet.flisk.si' }, { env: BASE }, { headers: { origin: 'https://platform.flisk.si' } }]) {
    expect((await ask(over)).status, JSON.stringify(over)).toBe(401);
  }
  expect((await ask({ method: 'POST' })).status).toBe(405);
  // The same key opens nothing that changes something, and not the person's data.
  for (const [method, path] of [['GET', '/person-data'], ['DELETE', '/person-data'], ['GET', '/api/agents'], ['POST', '/api/agents/disconnect'], ['POST', '/api/pending/p1/approve']]) {
    expect((await ask({ method, path })).status, path).toBeGreaterThanOrEqual(400);
  }
});

test('flisk-sh/secrets can test a new key of platform', async () => {
  expect((await start().ask({ path: '/fs1/check', action: 'check', why: 'cleanup' })).status).toBe(204);
});
