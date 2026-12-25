// Reading a repository and saving a change to it, through the real gateway and the real catalog, against a small GitHub that keeps
// branches and files (ADR 0159, 0160, 0161). The rules are tested against the action itself: an app cannot talk its way past them.
import { beforeEach, describe, expect, test } from 'bun:test';
import { ENV, NOW, harness, appAuth, token } from './support.js';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { cleanGithub } from '../src/github-access.js';
import { codeCall } from '../src/github-code.js';
import { sha256b64 } from '../src/agents.js';
import { saveGrant } from '../src/vault.js';

const APP = { GITHUB_ENABLED: 'true', GITHUB_CODE_APP_SLUG: 'flisk-code-test', GITHUB_CODE_CLIENT_ID: 'Iv1.test', GITHUB_CODE_CLIENT_SECRET: 'app-secret-value' };
const ON = { ...ENV, ...APP };
const REPO = 'alice/shop';
const DAY = 86400;
const hex = (n) => n.toString(16).padStart(40, '0');

// GitHub as far as this connector asks it. commits: sha -> {parents, files: {path: {text, mode}}}
function createGithub() {
  let n = 1;
  const file = (text, mode = '100644') => ({ text, mode });
  const first = hex(n++);
  const g = {
    calls: [], first, expiresIn: 28800, tokenCalls: [], ended: [], failPull: false, beforeSave: null,
    info: { default_branch: 'main', private: true, permissions: { push: true } },
    installs: [{ id: 7, account: { login: 'alice' }, repository_selection: 'selected', permissions: { contents: 'write', pull_requests: 'write' } }],
    chosen: [{ full_name: 'alice/shop' }],
    commits: { [first]: { parents: [], files: {
      'index.html': file('<h1>Shop</h1>\n<p>Price: 10</p>\n<p>Open</p>\n'), 'run.sh': file('#!/bin/sh\necho hi\n', '100755'), 'link': file('index.html', '120000'),
      'src/a.js': file('export const a = 1;\n'), '.github/workflows/ci.yml': file('on: push\n'), '.env': file('A=1\n'), 'logo.png': file('\u0000PNG'),
    } } },
    branches: { main: first }, trees: {}, pulls: [],
    commitTo(branch, files) { const sha = hex(n++); const parent = g.branches[branch]; g.commits[sha] = { parents: [parent], files: { ...g.commits[parent].files, ...files } }; g.branches[branch] = sha; return sha; },
    file,
    writes: () => g.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/repos/')),
  };
  const blobs = {};
  const blobOf = (f) => { const sha = hex(0xb10b0000 + [...f.text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 65521, 7)); blobs[sha] = f; return sha; };
  const ancestors = (sha) => (sha ? [sha, ...g.commits[sha].parents.flatMap(ancestors)] : []);
  const answer = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
  g.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || 'GET';
    if (u.host === 'github.com') {
      const body = Object.fromEntries(new URLSearchParams(init.body));
      g.tokenCalls.push(body);
      return answer({ access_token: `ghu_${g.tokenCalls.length}`, refresh_token: `ghr_${g.tokenCalls.length}`, expires_in: g.expiresIn });
    }
    const body = init.body ? JSON.parse(init.body) : undefined;
    g.calls.push({ method, path: u.pathname, body, auth: init.headers.authorization });
    if (method === 'DELETE' && u.pathname.startsWith('/applications/')) { g.ended.push({ path: u.pathname, auth: init.headers.authorization, ...body }); return answer(null, 204); }
    if (u.pathname === '/user/installations') return answer({ installations: g.installs });
    if (/^\/user\/installations\/\d+\/repositories$/.test(u.pathname)) return answer({ repositories: g.chosen });
    if (!u.pathname.startsWith(`/repos/${REPO}`)) return answer({}, 404);
    const p = decodeURIComponent(u.pathname.slice(`/repos/${REPO}`.length));
    let m;
    if (method === 'GET') {
      if (p === '') return answer(g.info);
      if ((m = p.match(/^\/git\/ref\/heads\/(.+)$/))) return g.branches[m[1]] ? answer({ object: { sha: g.branches[m[1]] } }) : answer({}, 404);
      if ((m = p.match(/^\/git\/commits\/(\w+)$/))) return g.commits[m[1]] ? answer({ tree: { sha: m[1] } }) : answer({}, 404);
      if ((m = p.match(/^\/git\/trees\/(\w+)$/))) {
        const files = g.commits[m[1]].files;
        const dirs = new Set(Object.keys(files).flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))));
        return answer({ truncated: false, tree: [...[...dirs].map((path) => ({ path, type: 'tree', mode: '040000' })), ...Object.entries(files).map(([path, f]) => ({ path, type: 'blob', mode: f.mode, sha: blobOf(f), size: f.text.length }))] });
      }
      if ((m = p.match(/^\/git\/blobs\/(\w+)$/))) return new Response(blobs[m[1]].text);
      if ((m = p.match(/^\/contents\/(.+)$/))) { const f = g.commits[u.searchParams.get('ref')]?.files[m[1]]; return f ? new Response(f.text) : answer({}, 404); }
      if ((m = p.match(/^\/compare\/(.+)\.\.\.(\w+)$/))) return g.commits[m[2]] ? answer({ status: ancestors(g.branches[m[1]]).includes(m[2]) ? 'behind' : 'diverged' }) : answer({}, 404);
      if (p === '/pulls') return answer(g.pulls.filter((x) => `alice:${x.head}` === u.searchParams.get('head')));
    }
    if (p === '/git/trees') {
      const files = { ...g.commits[body.base_tree].files };
      for (const f of body.tree) { if (f.sha === null) delete files[f.path]; else files[f.path] = { text: f.content, mode: f.mode }; }
      const sha = hex(n++); g.trees[sha] = files; return answer({ sha }, 201);
    }
    if (p === '/git/commits') { const sha = hex(n++); g.commits[sha] = { parents: body.parents, files: g.trees[body.tree], message: body.message }; g.beforeSave?.(); return answer({ sha }, 201); }
    if (p === '/git/refs') { const b = body.ref.replace('refs/heads/', ''); if (g.branches[b]) return answer({}, 422); g.branches[b] = body.sha; return answer({}, 201); }
    if ((m = p.match(/^\/git\/refs\/heads\/(.+)$/)) && method === 'PATCH') {
      if (body.force !== false || !ancestors(body.sha).includes(g.branches[m[1]])) return answer({}, 422);
      g.branches[m[1]] = body.sha; return answer({});
    }
    if (p === '/pulls' && method === 'POST') {
      if (g.failPull) return answer({}, 422);
      const pull = { number: g.pulls.length + 1, html_url: `https://github.com/${REPO}/pull/${g.pulls.length + 1}`, ...body }; g.pulls.push(pull); return answer(pull, 201);
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  return g;
}

let g, h, now;
const post = async (path, body, scopes, env = ON) => { const r = await h.post(path, body, { auth: await appAuth(scopes, { exp: now + 60 }), env }); return { status: r.status, body: await r.json() }; };
const act = (action, args, env) => post('/api/call', { connector: 'github', action, args }, ['read', 'write'], env);
const approve = (id) => post(`/api/pending/${id}/approve`, {}, ['approve']);
const change = (over = {}) => ({ repo: REPO, branch: 'flisk/new-price', base: g.first, title: 'Raise the price', files: [{ path: 'index.html', content: '<h1>Shop</h1>\n<p>Price: 12</p>\n<p>Open</p>\n' }], ...over });
const connect = (grant = {}) => saveGrant(h.db, ENV, 'alice', 'github', { access: 'ghu_0', refresh: 'ghr_0', expires: NOW + 8 * 3600, ...grant }, NOW);
const row = (id) => h.db.prepare('SELECT * FROM pending WHERE id = ?').bind(id).first();
const count = async (t) => (await h.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n;

beforeEach(async () => {
  g = createGithub();
  now = NOW;
  h = harness({ fetch: g.fetch, catalog: createCatalog(CATALOG), now: () => now });
  await connect();
});

describe('reading', () => {
  test('list_files answers the main branch, its commit and its files, without links', async () => {
    const r = (await act('list_files', { repo: REPO })).body.result;
    const data = r.data ?? r;
    expect(data).toMatchObject({ repo: REPO, defaultBranch: 'main', branch: 'main', commit: g.first, private: true, incomplete: false });
    expect(data.files.map((f) => f.path)).toContain('src/a.js');
    expect(data.files.map((f) => f.path)).not.toContain('link');
  });
  test('read_file answers the text at that commit', async () => {
    expect(JSON.stringify((await act('read_file', { repo: REPO, commit: g.first, path: 'src/a.js' })).body)).toContain('export const a = 1;');
  });
  test.each([['.env', 400], ['logo.png', 400], ['../x', 400], ['src//a.js', 400], ['.git/config', 400], ['nothing.txt', 404]])('read_file refuses %s', async (path, status) => {
    expect((await act('read_file', { repo: REPO, commit: g.first, path })).status).toBe(status);
  });
  test('a public repository can be read without choosing it, and still not changed', async () => {
    g.installs = [];
    g.info.private = false;
    expect((await act('list_files', { repo: REPO })).status).toBe(200);
    expect((await act('read_file', { repo: REPO, commit: g.first, path: 'src/a.js' })).status).toBe(200);
    expect((await act('save_change', change())).status).toBe(403);
  });
  test('a repository Flisk may not see says where to choose it', async () => {
    const r = await act('list_files', { repo: 'alice/other' });
    expect(r.status).toBe(404);
    expect(r.body.message).toContain('https://github.com/apps/flisk-code-test/installations/new');
  });
});

describe('saving', () => {
  test('nothing is written before the yes; the person gets every changed line; after it there is a branch and a pull request', async () => {
    const asked = await act('save_change', change({ summary: 'Asked by @bob' }));
    expect(asked.status).toBe(202);
    expect(g.writes()).toEqual([]);
    const { id, preview, summary } = asked.body.pending;
    expect(preview).toEqual({
      repo: REPO, private: true, branch: 'flisk/new-price', newBranch: true, into: 'main', title: 'Raise the price',
      files: [{ path: 'index.html', status: 'changed', added: 1, removed: 1, patch: '@@ -1,3 +1,3 @@\n <h1>Shop</h1>\n-<p>Price: 10</p>\n+<p>Price: 12</p>\n <p>Open</p>' }],
    });
    expect(summary).toContain('alice/shop');

    const done = await approve(id);
    expect(done.status).toBe(200);
    const saved = done.body.result.data ?? done.body.result;
    expect(saved).toMatchObject({ saved: true, branch: 'flisk/new-price', pullRequest: { number: 1, url: `https://github.com/${REPO}/pull/1`, isNew: true } });
    const commit = g.commits[g.branches['flisk/new-price']];
    expect(commit).toMatchObject({ parents: [g.first], message: 'Raise the price\n\nMade with Flisk Chat' });
    expect(commit.files['index.html'].text).toContain('12');
    expect(commit.files['src/a.js'].text).toBe('export const a = 1;\n');
    expect(g.branches.main).toBe(g.first);
    expect(g.pulls[0]).toMatchObject({ base: 'main', head: 'flisk/new-price' });
    expect(g.pulls[0].body).not.toContain('@bob');
    expect(g.writes().every((c) => c.auth === 'Bearer ghu_0')).toBe(true);
    expect((await approve(id)).status).toBe(410);
  });

  test('the next change is one more commit on the same pull request', async () => {
    await approve((await act('save_change', change())).body.pending.id);
    const base = g.branches['flisk/new-price'];
    const asked = await act('save_change', change({ base, title: 'Add a script', files: [{ path: 'src/b.js', content: 'b\n' }, { path: 'src/a.js', delete: true }] }));
    expect(asked.body.pending.preview).toMatchObject({ newBranch: false, files: [{ status: 'added' }, { status: 'deleted', removed: 1 }] });
    const done = await approve(asked.body.pending.id);
    expect((done.body.result.data ?? done.body.result).pullRequest).toMatchObject({ number: 1, isNew: false });
    const files = g.commits[g.branches['flisk/new-price']].files;
    expect([files['src/b.js'].text, files['src/a.js'], files['index.html'].text.includes('12')]).toEqual(['b\n', undefined, true]);
  });

  test('a script stays runnable', async () => {
    await approve((await act('save_change', change({ files: [{ path: 'run.sh', content: '#!/bin/sh\necho bye\n' }] }))).body.pending.id);
    expect(g.commits[g.branches['flisk/new-price']].files['run.sh'].mode).toBe('100755');
  });

  test('a branch that moved is never overwritten: before asking, before saving, and in the last moment', async () => {
    g.branches['flisk/new-price'] = g.first;
    const other = { 'index.html': g.file('somebody else') };
    const first = await act('save_change', change());
    const second = await act('save_change', change());
    const theirs = g.commitTo('flisk/new-price', other);
    expect((await act('save_change', change())).status).toBe(409);
    const late = await approve(first.body.pending.id);
    expect([late.status, late.body.error]).toEqual([409, 'conflict']);
    expect(g.writes()).toEqual([]);

    g.branches['flisk/new-price'] = g.first;
    let theirs2;
    g.beforeSave = () => { theirs2 = g.commitTo('flisk/new-price', other); };
    expect((await approve(second.body.pending.id)).status).toBe(409);
    expect(g.branches['flisk/new-price']).toBe(theirs2);
    expect(theirs).not.toBe(theirs2);
  });

  test('a new branch cannot start from commits that are not on the main branch', async () => {
    g.branches.other = g.first;
    const base = g.commitTo('other', { 'x.txt': g.file('unseen') });
    const r = await act('save_change', change({ base }));
    expect([r.status, r.body.message]).toEqual([400, 'a new branch must start from a commit of the main branch']);
  });

  test('a saved change whose pull request cannot be opened is not called a failure', async () => {
    g.failPull = true;
    const done = await approve((await act('save_change', change())).body.pending.id);
    expect(done.status).toBe(200);
    expect(done.body.result.data ?? done.body.result).toMatchObject({ saved: true, pullRequest: null, openPullRequestAt: `https://github.com/${REPO}/compare/main...flisk/new-price?expand=1` });
  });

  test('letters that hide are pointed out', async () => {
    const r = await act('save_change', change({ files: [{ path: 'src/a.js', content: 'const a = "\u202e1";\n' }] }));
    expect(r.body.pending.preview.files[0].hiddenCharacters).toBe(true);
  });
});

describe('what connectors refuses, whoever asks', () => {
  const f = (path, content = 'x\n') => ({ files: [{ path, content }] });
  test.each([
    ['the main branch', { branch: 'main' }],
    ['a branch that is not ours', { branch: 'feature/x' }],
    ['a branch name with a way out', { branch: 'flisk/../main' }],
    ['a workflow', f('.github/workflows/x.yml')],
    ['a workflow in other letters', f('.GitHub/workflows/x.yml')],
    ['.git', f('a/.git/config')],
    ['a file for keys', f('app/.env.local')],
    ['a private key file', f('server.pem')],
    ['a private key in a text', f('a.txt', '-----BEGIN RSA PRIVATE KEY-----\n')],
    ['a GitHub key in a text', f('a.txt', `t = "ghp_${'a'.repeat(36)}"`)],
    ['a link', f('link')],
    ['a file inside a file', f('index.html/x')],
    ['a folder', f('src')],
    ['a binary file', f('logo.png')],
    ['a file that is the same', f('src/a.js', 'export const a = 1;\n')],
    ['deleting what is not there', { files: [{ path: 'none', delete: true }] }],
    ['the same file twice', { files: [{ path: 'a', content: '1' }, { path: 'a', content: '2' }] }],
    ['too many files', { files: Array.from({ length: 31 }, (_, i) => ({ path: `f${i}`, content: 'x' })) }],
    ['too much text', f('a.txt', 'x'.repeat(512 * 1024 + 1))],
    ['a title that skips the checks', { title: 'Fix [skip ci]' }],
    ['no commit to start from', { base: 'main' }],
  ])('%s', async (_, over) => {
    const r = await act('save_change', change(over));
    expect([r.status, r.body.error]).toEqual([400, 'args']);
    expect(await count('pending')).toBe(0);
    expect(g.writes()).toEqual([]);
  });

  test('an example of a file for keys is an ordinary file', async () => {
    expect((await act('save_change', change(f('.env.example', 'KEY=\n')))).status).toBe(202);
  });

  test('the main branch, also when it is called flisk/something', async () => {
    g.info.default_branch = 'flisk/new-price';
    g.branches['flisk/new-price'] = g.first;
    expect((await act('save_change', change())).status).toBe(400);
  });

  test.each([
    ['not chosen', () => { g.chosen = []; }],
    ['not installed', () => { g.installs = []; }],
    ['installed without the right to write', () => { g.installs[0].permissions.contents = 'read'; }],
    ['a person who may only read', () => { g.info.permissions.push = false; }],
    ['an archived repository', () => { g.info.archived = true; }],
  ])('%s: 403 before anybody is asked', async (_, set) => {
    set();
    expect((await act('save_change', change())).status).toBe(403);
    expect(await count('pending')).toBe(0);
  });

  test('a right that was taken back between asking and the yes', async () => {
    const { id } = (await act('save_change', change())).body.pending;
    g.chosen = [];
    expect((await approve(id)).status).toBe(403);
    expect(g.writes()).toEqual([]);
  });

  test('an outside agent, also with GitHub ticked, and it is not told about it', async () => {
    const env = { ...ON, AGENTS_ENABLED: '1' };
    const t = `fat_${'c'.padEnd(43, 'x')}`;
    await h.db.prepare("INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES ('c', 'alice', 1, 'Claude', '[\"github\"]', ?)").bind(NOW).run();
    await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', 'c', ?)").bind(await sha256b64(t), NOW + 3600).run();
    const mcp = async (name, args) => (await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { auth: `Bearer ${t}`, env })).text();
    expect(await mcp('call', { connector: 'github', action: 'save_change', args: change() })).toContain('not_for_agents');
    expect(await mcp('call', { connector: 'github', action: 'list_files', args: { repo: REPO } })).toContain('not_for_agents');
    const about = await mcp('describe', { connector: 'github' });
    expect(about).toContain('get_issue');
    expect(about).not.toContain('save_change');
  });

  test('everything while it is switched off', async () => {
    for (const [action, args] of [['list_files', { repo: REPO }], ['save_change', change()]]) expect((await act(action, args, { ...ON, GITHUB_ENABLED: '' })).status).toBe(503);
    expect(g.calls).toEqual([]);
  });
});

describe('the files are not kept', () => {
  const ask = async () => (await act('save_change', change())).body.pending.id;
  test.each([
    ['saved', async (id) => { await approve(id); }],
    ['refused', async (id) => { await post(`/api/pending/${id}/refuse`, {}, ['approve']); }],
    ['failed', async (id) => { g.chosen = []; await approve(id); }],
    ['approved too late', async (id) => { now += 601; await approve(id); }],
    ['never answered', async (id) => { now += 901; await cleanGithub({ env: ON, db: h.db, deps: h.deps, catalog: h.deps.catalog }); }],
  ])('%s', async (_, end) => {
    const id = await ask();
    expect((await row(id)).args_json).toContain('Price: 12');
    await end(id);
    const left = await row(id);
    expect(left.args_json).toBe('{}');
    expect(left.summary).toContain('index.html');
  });
  test('the cleanup leaves a change that can still be approved', async () => {
    const id = await ask();
    await cleanGithub({ env: ON, db: h.db, deps: h.deps, catalog: h.deps.catalog });
    expect((await approve(id)).status).toBe(200);
  });
});

describe('the sign-in is a registered app', () => {
  const start = async (env = ON) => {
    const form = new URLSearchParams({ t: await token({ exp: now + 60 }), return: 'https://chat.flisk.si/' });
    return h.send(new Request('https://connectors.flisk.si/connect/github/start', { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }), env);
  };
  const signIn = async () => {
    const res = await start();
    const to = new URL(res.headers.get('location'));
    const back = await h.send(new Request(`https://connectors.flisk.si/oauth/github/callback?code=c1&state=${to.searchParams.get('state')}`, { headers: { cookie: res.headers.get('set-cookie').split(';')[0] } }), ON);
    return { to, back };
  };

  test('it sends the id, never the secret, and asks for no scope; the secret goes only to the token address', async () => {
    const { to, back } = await signIn();
    expect(to.searchParams.get('client_id')).toBe('Iv1.test');
    expect(to.searchParams.has('scope')).toBe(false);
    expect(to.href).not.toContain('app-secret-value');
    expect(back.status).toBe(303);
    expect(g.tokenCalls[0]).toMatchObject({ client_id: 'Iv1.test', client_secret: 'app-secret-value', code: 'c1' });
  });

  test.each([['switched off', { GITHUB_ENABLED: '' }], ['no secret', { GITHUB_CODE_CLIENT_SECRET: '' }]])('%s: 503, and nobody is sent to GitHub', async (_, over) => {
    expect((await start({ ...ON, ...over })).status).toBe(503);
  });

  test('a key that ran out is renewed with the secret', async () => {
    await connect({ expires: NOW - 1 });
    expect((await act('list_files', { repo: REPO })).status).toBe(200);
    expect(g.tokenCalls[0]).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ghr_0', client_secret: 'app-secret-value' });
    expect(g.calls[0].auth).toBe('Bearer ghu_1');
  });

  test('it ends 30 days after connecting, also when it was used and renewed, here and at GitHub', async () => {
    await signIn();
    now = NOW + 29 * DAY;
    expect((await act('list_files', { repo: REPO })).status).toBe(200);
    now = NOW + 30 * DAY;
    const late = await act('list_files', { repo: REPO });
    expect([late.status, late.body.error]).toEqual([409, 'needs_reconnect']);
    await cleanGithub({ env: ON, db: h.db, deps: h.deps, catalog: h.deps.catalog });
    expect(g.ended).toHaveLength(1);
    expect((await h.db.prepare("SELECT grant_enc, status FROM grants WHERE connector = 'github'").first())).toEqual({ grant_enc: null, status: 'revoked' });
  });

  test('disconnecting ends it at GitHub, and our copy goes even when GitHub does not answer', async () => {
    expect((await post('/api/revoke', { connector: 'github' }, ['manage'])).body).toEqual({ revoked: 1 });
    expect(g.ended[0]).toEqual({ path: '/applications/Iv1.test/grant', auth: `Basic ${btoa('Iv1.test:app-secret-value')}`, access_token: 'ghu_0' });
    await connect();
    h.deps.fetch = () => Promise.reject(new Error('down'));
    expect((await post('/api/revoke', { connector: 'github' }, ['manage'])).status).toBe(200);
    expect((await h.db.prepare("SELECT grant_enc FROM grants WHERE connector = 'github'").first()).grant_enc).toBe(null);
  });
});

describe('a slow GitHub', () => {
  const ctx = (fetch, limits) => ({ fetch, token: 'ghu_0', env: ON, limits });
  const stall = (when) => (url, init) => (when(new URL(url).pathname, init.method)
    ? new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason)))
    : g.fetch(url, init));
  test('one that stalls before the branch moves saves nothing, and says so in time', async () => {
    const slow = ctx(stall((path, method) => path.endsWith('/git/commits') && method === 'POST'), { prepareMs: 60, allMs: 500 });
    await expect(codeCall('save_change', slow, change())).rejects.toMatchObject({ status: 504 });
    expect(Object.keys(g.branches)).toEqual(['main']);
  });
  test('one that stalls at the pull request has saved the change, and the person gets the page that opens it', async () => {
    const slow = ctx(stall((path) => path.endsWith('/pulls')), { prepareMs: 1000, allMs: 80 });
    expect(await codeCall('save_change', slow, change())).toMatchObject({ saved: true, pullRequest: null });
    expect(g.branches['flisk/new-price']).toBeDefined();
  });
});

describe('signing out of Chat ends what Chat may use', () => {
  const AGENTS = { ...ON, AGENTS_ENABLED: '1' };
  const out = (body = {}, scopes = ['manage']) => post('/api/revoke', { connector: 'github', only: 'app', ...body }, scopes, AGENTS);
  const agent = async (connectors = ['github'], expires = NOW + 90 * DAY) => {
    const t = `fat_${'d'.padEnd(43, 'x')}`;
    await h.db.prepare("INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES ('c', 'alice', 1, 'Claude', ?, ?)").bind(JSON.stringify(connectors), NOW).run();
    await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', 'c', ?), ('r', 'refresh', 'c', ?)").bind(await sha256b64(t), NOW + 3600, expires).run();
    return async (name, args) => (await h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { auth: `Bearer ${t}`, env: AGENTS })).text();
  };
  const status = async () => {
    const r = await h.send(new Request('https://connectors.flisk.si/api/connections', { headers: { authorization: await appAuth(['read'], { exp: now + 60 }) } }), AGENTS);
    return (await r.json()).connections.find((c) => c.name === 'github').status;
  };
  const kept = async () => (await h.db.prepare("SELECT grant_enc FROM grants WHERE connector = 'github'").first()).grant_enc !== null;

  test('with no outside agent it ends the connection, at GitHub too', async () => {
    expect((await out()).body).toEqual({ revoked: 1 });
    expect(g.ended).toHaveLength(1);
    expect(await kept()).toBe(false);
  });

  test.each([['has not ticked GitHub', ['weather'], undefined], ['is signed out', ['github'], NOW - 1]])('an agent that %s keeps nothing', async (_, ticked, expires) => {
    await agent(ticked, expires);
    expect((await out()).body).toEqual({ revoked: 1 });
  });

  test('an outside agent goes on, and Chat cannot use the connection, nor approve what waited, until the person connects again', async () => {
    const mcp = await agent();
    const { id } = (await act('save_change', change(), AGENTS)).body.pending;
    expect((await out()).body).toEqual({ revoked: 0, closed: true });
    expect((await out()).body).toEqual({ revoked: 0, closed: true });
    expect((await h.db.prepare("SELECT closed_to FROM grants WHERE connector = 'github'").first()).closed_to).toBe('["chat"]');
    expect(g.ended).toEqual([]);

    const asked = g.calls.length;
    expect((await act('list_files', { repo: REPO }, AGENTS)).body.error).toBe('not_connected');
    expect((await act('save_change', change(), AGENTS)).body.error).toBe('not_connected');
    expect((await approve(id)).body.error).toBe('not_connected');
    expect(g.calls).toHaveLength(asked);
    expect(await status()).toBe('not_connected');

    expect(await mcp('call', { connector: 'github', action: 'get_issue', args: { repo: REPO, number: 1 } })).not.toContain('not_connected');
    expect(await mcp('list_connections', {})).toMatch(/github.{0,120}connected/s);
    expect(g.calls.length).toBeGreaterThan(asked);

    await connect();
    expect(await status()).toBe('connected');
    expect((await act('list_files', { repo: REPO }, AGENTS)).status).toBe(200);
  });

  test('a renewed key stays closed to Chat', async () => {
    const mcp = await agent();
    await connect({ expires: NOW - 1 });
    await out();
    await mcp('call', { connector: 'github', action: 'get_issue', args: { repo: REPO, number: 1 } });
    expect(g.tokenCalls).toHaveLength(1);
    expect(await status()).toBe('not_connected');
  });

  test('once the last agent is gone, the hourly cleanup ends it at GitHub', async () => {
    await agent();
    await out();
    const clean = () => cleanGithub({ env: AGENTS, db: h.db, deps: h.deps, catalog: h.deps.catalog });
    await clean();
    expect(await kept()).toBe(true);
    await h.db.prepare("UPDATE agent_connections SET revoked_at = ? WHERE id = 'c'").bind(NOW).run();
    await clean();
    expect([await kept(), g.ended.length]).toEqual([false, 1]);
  });

  test('without "only" it still ends for everybody, an unknown "only" is refused, and it needs the right to manage', async () => {
    await agent();
    expect((await out({ only: 'chat' })).status).toBe(400);
    expect((await out({}, ['read'])).status).toBe(403);
    expect((await out({ only: undefined })).body).toEqual({ revoked: 1 });
  });
});
