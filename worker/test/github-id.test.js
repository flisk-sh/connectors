// The GitHub id next to each login in the vault (ADR 0136): the fill, the check of who a row belongs to, and each writer.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { ENV, NAME, NOW, createUpstream, harness } from './support.js';
import { createFakeD1 } from './fake-d1.js';
import { FLEET_KEY_ENV, fleetClaims } from './fleet-key.js';
import { BATCH, claimLogin, fillGithubIds, startGithubIdFill } from '../src/github-id.js';
import { loadGrant, saveGrant } from '../src/vault.js';
import { getAutoRepo, setAutoRepo } from '../src/auto-repos.js';
import { cleanFleetPods } from '../src/fleet-cleanup.js';
import { call as fleetCall } from '../src/adapters/fleet-computers.js';
import { approvePending, runCall } from '../src/gateway.js';
import { authenticateAgent, sha256b64 } from '../src/agents.js';
import { listConnections } from '../src/connections.js';

const GRANT = { access: 'access-1', refresh: '', expires: null };
const iso = (seconds) => new Date(seconds * 1000).toISOString();
const YEAR = 365 * 86400;

// GitHub's GET /users/<login>. users: login -> {id, created (unix), type} or an HTTP status.
function github(users) {
  const asked = [];
  const fetch = async (url) => {
    const login = String(url).replace('https://api.github.com/users/', '');
    asked.push(login);
    const u = users[login] ?? 404;
    if (u instanceof Error) throw u;
    if (typeof u === 'number') return new Response('{}', { status: u });
    return Response.json({ id: u.id, type: u.type ?? 'User', created_at: iso(u.created ?? NOW - YEAR) });
  };
  return { fetch, asked };
}

const idsOf = (db, login) =>
  ['grants', 'pending', 'fleet_pods', 'auto_repos'].map((t) => db.raw.query(`SELECT github_id FROM ${t} WHERE login = ?`).get(login)?.github_id);

// One row in each table, all made at `at`, none with an id.
function seed(db, login, at = NOW) {
  db.raw.query('INSERT INTO grants (login, connector, updated) VALUES (?, ?, ?)').run(login, NAME, iso(at));
  db.raw.query("INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created) VALUES (?, ?, 'chat', 'x', 'y', '{}', 'h', ?)").run(`p-${login}`, login, at);
  db.raw.query('INSERT INTO fleet_pods (id, login, created, until) VALUES (?, ?, ?, ?)').run(`f-${login}`, login, iso(at), iso(at));
  db.raw.query('INSERT INTO auto_repos (repo, login, updated) VALUES (?, ?, ?)').run(`o/${login}`, login, iso(at));
}

describe('the one-time fill', () => {
  let log;
  afterEach(() => log?.mockRestore());

  test('it writes the id into every table, once', async () => {
    const db = createFakeD1();
    seed(db, 'alice');
    const gh = github({ alice: { id: 42 } });
    expect(await fillGithubIds(db, gh.fetch, NOW)).toEqual({ asked: 1, filled: 1 });
    expect(idsOf(db, 'alice')).toEqual([42, 42, 42, 42]);
    expect(await fillGithubIds(db, gh.fetch, NOW)).toEqual({ asked: 0, filled: 0 });
    expect(gh.asked).toEqual(['alice']);
  });

  test('a name taken by a newer account stays empty, and the log names nobody', async () => {
    const db = createFakeD1();
    seed(db, 'alice', NOW - 2 * YEAR);
    log = spyOn(console, 'log').mockImplementation(() => {});
    const gh = github({ alice: { id: 999, created: NOW - YEAR } });
    await fillGithubIds(db, gh.fetch, NOW);
    expect(idsOf(db, 'alice')).toEqual([null, null, null, null]);
    expect(log.mock.calls.flat().join(' ')).toContain('newer account');
    expect(log.mock.calls.flat().join(' ')).not.toMatch(/alice|999/);
    await fillGithubIds(db, gh.fetch, NOW);
    expect(gh.asked).toHaveLength(1);
  });

  test('the oldest row decides, whichever table holds it', async () => {
    const db = createFakeD1();
    seed(db, 'alice');
    db.raw.query("INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES ('a', 'alice', 1, 'Claude', '[]', ?)").run(NOW - 2 * YEAR);
    log = spyOn(console, 'log').mockImplementation(() => {});
    await fillGithubIds(db, github({ alice: { id: 999, created: NOW - YEAR } }).fetch, NOW);
    expect(idsOf(db, 'alice')).toEqual([null, null, null, null]);
  });

  test('no such account, or an organization, stays empty and is not asked again', async () => {
    const db = createFakeD1();
    seed(db, 'gone');
    seed(db, 'org');
    const gh = github({ org: { id: 5, type: 'Organization' } });
    await fillGithubIds(db, gh.fetch, NOW);
    await fillGithubIds(db, gh.fetch, NOW);
    expect(gh.asked.sort()).toEqual(['gone', 'org']);
    expect([...idsOf(db, 'gone'), ...idsOf(db, 'org')]).toEqual(Array(8).fill(null));
  });

  test('a rate limit ends the batch, and everyone is asked later', async () => {
    const db = createFakeD1();
    seed(db, 'alice');
    seed(db, 'bob');
    const limited = github({ alice: 403, bob: 403 });
    await fillGithubIds(db, limited.fetch, NOW);
    expect(limited.asked).toEqual(['alice']);
    const gh = github({ alice: { id: 1 }, bob: { id: 2 } });
    await fillGithubIds(db, gh.fetch, NOW + 3600);
    expect(gh.asked).toEqual(['bob', 'alice']); // the one not tried yet goes first
    expect(idsOf(db, 'alice')).toEqual([1, 1, 1, 1]);
  });

  test('another failure keeps the login for later and goes on', async () => {
    const db = createFakeD1();
    seed(db, 'alice');
    seed(db, 'bob');
    const gh = github({ alice: new Error('network'), bob: { id: 2 } });
    expect(await fillGithubIds(db, gh.fetch, NOW)).toEqual({ asked: 2, filled: 1 });
    expect(await fillGithubIds(db, github({ alice: { id: 1 } }).fetch, NOW)).toEqual({ asked: 1, filled: 1 });
  });

  test('one batch asks about a few logins only', async () => {
    const db = createFakeD1();
    for (let i = 0; i < BATCH + 2; i++) seed(db, `user${i}`);
    const gh = github({});
    await fillGithubIds(db, gh.fetch, NOW);
    expect(gh.asked).toHaveLength(BATCH);
  });

  test('a request starts it once an hour', async () => {
    const db = createFakeD1();
    const waiting = [];
    const ctx = { waitUntil: (p) => waiting.push(p) };
    const last = { hour: -1 };
    expect(startGithubIdFill({ DB: db }, ctx, github({}).fetch, 0, last)).toBe(true);
    expect(startGithubIdFill({ DB: db }, ctx, github({}).fetch, 1000, last)).toBe(false);
    expect(startGithubIdFill({ DB: db }, undefined, github({}).fetch, 3_600_000, last)).toBe(false);
    await Promise.all(waiting);
  });
});

describe('a row stored for another GitHub id is not the caller\'s', () => {
  test('grants: the same id and an unknown one on either side read it, another id does not', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', NAME, GRANT, NOW, 42);
    for (const known of [42, undefined, null]) expect((await loadGrant(db, ENV, 'alice', NAME, known)).grant.access).toBe('access-1');
    expect(await loadGrant(db, ENV, 'alice', NAME, 999)).toBeNull();
    await saveGrant(db, ENV, 'bob', NAME, GRANT, NOW);
    expect((await loadGrant(db, ENV, 'bob', NAME, 999)).grant.access).toBe('access-1');
  });

  test('a grant saved without the id loses the old one, and the fill asks about that login again', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', NAME, GRANT, NOW);
    const gh = github({ alice: { id: 42 } });
    await fillGithubIds(db, gh.fetch, NOW);
    await saveGrant(db, ENV, 'alice', NAME, GRANT, NOW + 60);
    expect(db.raw.query('SELECT github_id FROM grants').get().github_id).toBeNull();
    await fillGithubIds(db, gh.fetch, NOW + 3600);
    expect(db.raw.query('SELECT github_id FROM grants').get().github_id).toBe(42);
  });

  async function agent(githubId) {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await saveGrant(h.db, ENV, 'alice', NAME, GRANT, NOW, 42);
    const token = `fat_${'a'.repeat(43)}`;
    h.db.raw.query("INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES ('c1', 'alice', ?, 'Claude', ?, ?)").run(githubId, JSON.stringify([NAME]), NOW);
    h.db.raw.query("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', 'c1', ?)").run(await sha256b64(token), NOW + 60);
    const ctx = { env: ENV, db: h.db, deps: h.deps, catalog: h.deps.catalog };
    const claims = await authenticateAgent(ctx, `Bearer ${token}`);
    return { h, ctx, claims, up };
  }
  const write = (ctx, claims) => runCall(ctx, claims, NAME, 'items_remove', { id: 7 });

  test('an outside agent brings its id: it sees and uses only its own grant, and its waiting rows keep the id', async () => {
    const own = await agent(42);
    expect(own.claims.githubId).toBe(42);
    expect((await write(own.ctx, own.claims)).status).toBe(202);
    expect(own.h.db.raw.query('SELECT github_id FROM pending').get().github_id).toBe(42);

    const other = await agent(999);
    const res = await write(other.ctx, other.claims);
    expect(res.body).not.toHaveProperty('pending');
    const list = await listConnections(other.h.db, 'alice', other.h.deps.catalog, { env: ENV, githubId: 999 });
    expect(list.find((c) => c.name === NAME).status).toBe('not_connected');
  });

  test('an approved call runs for who parked it: a grant now stored for another id is not used', async () => {
    const { h, ctx, claims, up } = await agent(42);
    const { body } = await write(ctx, claims);
    await saveGrant(h.db, ENV, 'alice', NAME, GRANT, NOW, 999);
    const out = await approvePending(ctx, { app: 'account', login: 'alice', scopes: ['approve'] }, body.pending.id);
    expect(out.status).not.toBe(200);
    expect(up.state.toolCalls).toHaveLength(0);
  });
});

describe('the other writers', () => {
  const recorder = () => {
    const sent = [];
    return { sent, fetch: async (url, init) => (sent.push({ url, ...init }), Response.json({ id: 'p1' })) };
  };

  test('a computer keeps the id of who started it, and the call to fleet names it', async () => {
    const db = createFakeD1();
    const { sent, fetch } = recorder();
    await fleetCall({ action: 'pod_create', args: {}, env: FLEET_KEY_ENV, fetch, login: 'alice', githubId: 42, db });
    expect(db.raw.query('SELECT github_id FROM fleet_pods').get().github_id).toBe(42);
    expect((await fleetClaims(sent[0].headers, 'pod_create')).githubId).toBe(42);

    // Another person with the same name does not remove the row.
    await fleetCall({ action: 'pod_stop', args: { id: 'p1' }, env: FLEET_KEY_ENV, fetch, login: 'alice', githubId: 999, db });
    expect(db.raw.query('SELECT count(*) AS n FROM fleet_pods').get().n).toBe(1);

    db.raw.query("UPDATE fleet_pods SET until = '2000-01-01'").run();
    await cleanFleetPods({ DB: db, ...FLEET_KEY_ENV }, fetch);
    expect((await fleetClaims(sent.at(-1).headers, 'pod_stop')).githubId).toBe(42);
  });

  test('a repo turned on by a comment keeps the sender\'s id', async () => {
    const db = createFakeD1();
    await setAutoRepo(db, { repo: 'o/r', login: 'alice', githubId: 42, on: true });
    expect(db.raw.query('SELECT github_id FROM auto_repos').get().github_id).toBe(42);
    await setAutoRepo(db, { repo: 'o/r', login: 'bob', on: true });
    expect(db.raw.query('SELECT github_id FROM auto_repos').get().github_id).toBeNull();
    expect((await getAutoRepo(db, 'o/r')).login).toBe('bob');
  });
});

test('a login stays one path segment in the question to GitHub', async () => {
  const db = createFakeD1();
  seed(db, 'a/b?c');
  const gh = github({});
  await expect(claimLogin(db, gh.fetch, { login: 'a/b?c', githubId: 1 })).rejects.toThrow('no GitHub id yet');
  expect(gh.asked).toEqual(['a%2Fb%3Fc']);
});
