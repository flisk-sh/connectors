import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { problems } from './validate.mjs';
import { publicCapabilities } from './worker/src/catalog.js';

const good = { service: 'x', kind: 'none', origin: 'https://x.flisk.si', auth: 'none', capabilities: [{ id: 'a', title: 'A', does: 'Reads.', access: 'read', http: 'GET https://x.flisk.si/a' }] };
const withAction = (change) => ({ ...good, capabilities: [{ ...good.capabilities[0], ...change }] });
const readOp = { operation: 'Things' };

test('a good file has no problems', () => assert.deepEqual(problems('x.json', good), []));
test('check-chat-copy resolves a sibling path containing a space', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'studio copy '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, 'connectors');
  for (const file of ['check-chat-copy.mjs', 'studio-copy.mjs', 'fleet-copy.mjs', 'worker/package.json', 'worker/src/adapters/studio.js', 'connectors/studio.json', 'connectors/fleet-computers.json']) {
    const target = join(checkout, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(new URL(file, import.meta.url), target);
  }
  const chatCopy = join(root, 'chat', 'capabilities', 'studio.json');
  mkdirSync(dirname(chatCopy), { recursive: true });
  writeFileSync(chatCopy, JSON.stringify({
    origin: 'https://studio.flisk.si',
    capabilities: [{ id: 'photo-editor', link: 'https://studio.flisk.si/#editor' }],
  }));

  const fleetCopy = join(root, 'chat', 'capabilities', 'fleet.json');
  writeFileSync(fleetCopy, JSON.stringify({ service: 'fleet', capabilities: [] }));

  const result = spawnSync(process.execPath, ['check-chat-copy.mjs'], {
    cwd: checkout,
    env: { ...process.env, CHAT_STUDIO_JSON: '', CHAT_FLEET_JSON: '', CI: '1' },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /studio\.json: matches chat/);
  assert.match(result.stdout, /fleet-computers\.json: matches chat/);
});
test('an action without access is refused', () => assert.ok(problems('x.json', withAction({ access: undefined })).some((p) => /access must be/.test(p))));
test('a read action that changes things is refused', () => assert.equal(problems('x.json', withAction({ http: 'DELETE /a' })).length, 1));
test('an unknown auth is refused', () => assert.equal(problems('x.json', { ...good, auth: 'magic' }).length, 1));
test('a wrong file name is refused', () => assert.equal(problems('y.json', good).length, 1));
test('a GraphQL read may POST when it says so', () => assert.deepEqual(problems('x.json', withAction({ http: 'POST /graphql', graphql: true, input: readOp })), []));
test('a relative GET path on a kind none connector with no adapter is refused', () => {
  assert.equal(problems('x.json', withAction({ http: 'GET /a' })).length, 1);
  assert.equal(problems('x.json', withAction({ http: 'GET /api/trending?period={period}' })).length, 1);
});
test('a relative GET path is allowed on a kind none connector that has an adapter', () => {
  assert.deepEqual(problems('weather.json', { ...good, service: 'weather', capabilities: [{ ...good.capabilities[0], http: 'GET /a' }] }), []);
});
test('a read that POSTs without graphql is refused', () => assert.equal(problems('x.json', withAction({ http: 'POST /a' })).length, 1));
test('a provider search that POSTs is allowed only with postRead on an oauth connector', () => {
  const oauth = { ...good, kind: 'oauth', oauth: { authorize: 'https://a.example/auth', token: 'https://a.example/token', pkce: 'S256', client: 'https://c.example/x', redirect: 'https://c.example/y' }, auth: 'notion-oauth' };
  const search = (extra) => ({ ...oauth, capabilities: [{ ...good.capabilities[0], http: 'POST /v1/search', input: {}, ...extra }] });
  assert.deepEqual(problems('x.json', search({ postRead: true })), []);
  assert.equal(problems('x.json', search({})).length, 1);
  assert.equal(problems('x.json', withAction({ http: 'POST /a', postRead: true })).length, 1);
});
test('linear-oauth is a known auth', () => assert.deepEqual(problems('x.json', { ...good, auth: 'linear-oauth' }), []));
test('slack-oauth is a known auth', () => assert.deepEqual(problems('x.json', { ...good, auth: 'slack-oauth' }), []));
test('google-oauth is a known auth', () => assert.deepEqual(problems('x.json', { ...good, auth: 'google-oauth' }), []));
const gql = (change) => withAction({ http: 'POST /g', graphql: true, input: { operation: 'ProductGrid' }, ...change });
test('a write may POST with graphql: true', () => assert.deepEqual(problems('x.json', gql({ access: 'write', input: { operation: 'CartCreate' } })), []));
test('a mutation labelled read is refused', () => assert.equal(problems('x.json', gql({ input: { operation: 'CartAddLine' } })).length, 1));
test('a commerce GraphQL read without an operation is refused', () => assert.equal(problems('commerce.json', { ...good, service: 'commerce', capabilities: [{ ...good.capabilities[0], http: 'POST /g', graphql: true, input: {} }] }).length, 1));
test('graphql: true on a GET is refused', () => assert.equal(problems('x.json', withAction({ graphql: true, input: readOp })).length, 1));
test('login.flisk.si auth needs connect', () => {
  const uk = { ...good, kind: 'user-key', capabilities: [{ ...good.capabilities[0], http: 'GET /a' }] };
  assert.equal(problems('x.json', { ...uk, auth: 'login.flisk.si' }).length, 1);
  assert.deepEqual(problems('x.json', { ...uk, auth: 'login.flisk.si', connect: 'x' }), []);
});
const shop = (change) => ({ ...good, service: 'commerce', capabilities: [{ ...good.capabilities[0], ...change }] });
test('commerce refuses a pay or order action', () => {
  assert.equal(problems('commerce.json', shop({ id: 'order_create' })).length, 1);
  assert.equal(problems('commerce.json', shop({ id: 'pay_cart' })).length, 1);
});
test('commerce refuses a price in an input', () => {
  assert.equal(problems('commerce.json', shop({ input: { price: 'x' } })).length, 1);
  assert.equal(problems('commerce.json', shop({ input: { total: 'x' } })).length, 1);
});
test('a POST read needs graphql: true, a GET read does not', () => {
  assert.deepEqual(problems('x.json', withAction({ http: 'POST /storefront/graphql', graphql: true, input: readOp })), []);
  assert.equal(problems('x.json', withAction({ http: 'POST /storefront/graphql' })).length, 1);
  assert.deepEqual(problems('x.json', withAction({ http: 'GET https://x.flisk.si/categories' })), []);
});

// Login-run OAuth connectors (thor): the flow's addresses live here, never a secret, and every read names its MCP tool.
import { readdirSync, readFileSync } from 'node:fs';
const thor = JSON.parse(readFileSync(new URL('connectors/thor.json', import.meta.url), 'utf8'));
test('thor is valid', () => assert.deepEqual(problems('thor.json', thor), []));
test('an oauth block with a secret is refused', () => assert.ok(problems('thor.json', { ...thor, oauth: { ...thor.oauth, client_secret: 'x' } }).some((p) => /secret/.test(p))));
test('an oauth block without PKCE is refused', () => assert.ok(problems('thor.json', { ...thor, oauth: { ...thor.oauth, pkce: undefined } }).some((p) => /pkce/.test(p))));
test('a read without its mcpTool is refused', () => assert.ok(problems('thor.json', { ...thor, capabilities: [{ ...thor.capabilities[0], mcpTool: undefined }] }).some((p) => /mcpTool/.test(p))));
test('thor has no write tool', () => assert.ok(thor.capabilities.every((c) => c.access === 'read' && c.mcpTool !== 'mutate_graphql')));
// The note must describe the path the worker really runs: kind oauth goes straight to Thor's authorize and MCP addresses,
// never through login.flisk.si (login brokering is only for kind user-key with auth login.flisk.si and a connect name).
test('thor note does not describe a login-brokered path', () => {
  assert.equal(thor.kind, 'oauth');
  assert.notEqual(thor.kind, 'user-key');
  assert.doesNotMatch(thor.note, /login\.flisk\.si/);
  assert.match(thor.note, /auth\.thorcommerce\.io/);
  assert.match(thor.note, /mcp\.thorcommerce\.io/);
});
test('thor auth and connect match the direct OAuth path', () => {
  assert.equal(thor.kind, 'oauth');
  assert.equal(thor.connect, undefined);
  assert.notEqual(thor.auth, 'login.flisk.si');
  assert.ok(problems('x.json', kinded('oauth', { oauth: oauthBlock, connect: 'x' })).some((p) => /connect is only for kind user-key/.test(p)));
  assert.ok(problems('x.json', kinded('oauth', { oauth: oauthBlock, auth: 'login.flisk.si' })).some((p) => /login\.flisk\.si is only for kind user-key/.test(p)));
});

// Kinds: every connector file declares one, and the kind decides what else it may hold.
// Only kind none may hold an absolute GET read, so the other kinds keep the relative path they always had.
const kinded = (kind, change = {}) => ({ ...good, kind, capabilities: [{ ...good.capabilities[0], http: kind === 'none' ? 'GET https://x.flisk.si/a' : 'GET /a' }], ...change });
const oauthBlock = { authorize: 'https://p.example/authorize', token: 'https://p.example/token', pkce: 'S256', client: 'https://connectors.flisk.si/oauth/x-client.json', redirect: 'https://connectors.flisk.si/oauth/x/callback' };
test('kind is required', () => assert.ok(problems('x.json', { ...good, kind: undefined }).some((p) => /kind is required/.test(p))));
test('worker README kind guidance matches validate.mjs', () => {
  const readme = readFileSync(new URL('worker/README.md', import.meta.url), 'utf8');
  const adding = readme.split('## Adding a connector')[1].split('\n2.')[0];
  assert.match(adding, /`kind` is required/);
  assert.doesNotMatch(adding, /missing means derived/);
});
test('an unknown kind is refused', () => assert.ok(problems('x.json', kinded('magic')).some((p) => /kind is required/.test(p))));
test('each of the four kinds is accepted', () => {
  assert.deepEqual(problems('x.json', kinded('none')), []);
  assert.deepEqual(problems('x.json', kinded('user-key')), []);
  assert.deepEqual(problems('x.json', kinded('platform', { auth: 'fleet-key' })), []);
  assert.deepEqual(problems('x.json', kinded('oauth', { oauth: oauthBlock })), []);
});
test('kind oauth without an oauth block is refused', () => assert.ok(problems('x.json', kinded('oauth')).some((p) => /needs an oauth block/.test(p))));
test('platform and none must not have an oauth block', () => {
  assert.ok(problems('x.json', kinded('platform', { auth: 'fleet-key', oauth: oauthBlock })).some((p) => /must not have an oauth block/.test(p)));
  assert.ok(problems('x.json', kinded('none', { oauth: oauthBlock })).some((p) => /must not have an oauth block/.test(p)));
});
test('user-key with an oauth block is refused', () => assert.ok(problems('x.json', kinded('user-key', { oauth: oauthBlock })).some((p) => /only for kind oauth/.test(p))));
test('every GraphQL read needs input.operation, for any service', () => {
  assert.ok(problems('x.json', withAction({ http: 'POST /g', graphql: true, input: {} })).some((p) => /input.operation/.test(p)));
  assert.ok(problems('linear.json', withAction({ http: 'POST /g', graphql: true, input: { key: 'k' } })).some((p) => /input.operation/.test(p)));
});
const connectorsDir = new URL('connectors/', import.meta.url);
const connectorFiles = readdirSync(connectorsDir).filter((file) => file.endsWith('.json'));

test('every connector file in the catalog is valid', () => {
  for (const file of connectorFiles) {
    const m = JSON.parse(readFileSync(new URL(file, connectorsDir), 'utf8'));
    assert.deepEqual(problems(file, m), [], file);
  }
});

const commerce = (cap) => ({ ...good, service: 'commerce', kind: 'user-key', auth: 'login.flisk.si', connect: 'commerce-storefront', capabilities: [{ ...good.capabilities[0], ...cap }] });
test('a commerce publish or update that is not access write is refused', () => {
  assert.equal(problems('commerce.json', commerce({ id: 'product_publish', access: 'read', http: 'POST /storefront/graphql', graphql: true, input: { operation: 'ProductGrid' } })).length, 1);
  assert.deepEqual(problems('commerce.json', commerce({ id: 'product_publish', access: 'write', summary: 'Publish {id}', http: 'POST /storefront/graphql', graphql: true, input: { operation: 'ProductGrid' } })), []);
});
test('a commerce write needs a summary template for the approver', () => {
  assert.deepEqual(problems('commerce.json', commerce({ id: 'cart_create', access: 'write', summary: 'Create a cart', http: 'POST /storefront/graphql', graphql: true, input: { operation: 'CartCreate' } })), []);
  assert.equal(problems('commerce.json', commerce({ id: 'cart_create', access: 'write', http: 'POST /storefront/graphql', graphql: true, input: { operation: 'CartCreate' } })).length, 1);
});

// Product publish and update (ADR 0106, Decision: product publish shape): write capabilities with a readable summary, and refused without one.
const commerceFile = JSON.parse(readFileSync(new URL('connectors/commerce.json', import.meta.url), 'utf8'));
test('product_publish and product_update are accepted write capabilities with a summary', () => {
  assert.deepEqual(problems('commerce.json', commerceFile), []);
  for (const id of ['product_publish', 'product_update']) {
    const cap = commerceFile.capabilities.find((c) => c.id === id);
    assert.ok(cap, id);
    assert.equal(cap.access, 'write');
    assert.equal(typeof cap.summary, 'string');
  }
});
test('a product update without a summary is refused', () => {
  assert.equal(problems('commerce.json', commerce({ id: 'product_update', access: 'write', http: 'POST /storefront/graphql', graphql: true, input: { operation: 'ProductUpdate' } })).length, 1);
});
test('a product publish that is not access write is refused', () => {
  assert.equal(problems('commerce.json', commerce({ id: 'product_publish', access: 'read', summary: 'Publish', http: 'POST /storefront/graphql', graphql: true, input: { operation: 'ProductGrid' } })).length, 1);
});
test('a default is a non-empty string for a placeholder of the http URL', () => {
  const rel = { http: 'GET https://x.flisk.si/a?p={p}' };
  assert.deepEqual(problems('x.json', withAction({ ...rel, defaults: { p: 'daily' } })), []);
  assert.equal(problems('x.json', withAction({ ...rel, defaults: { q: 'daily' } })).length, 1);
  assert.equal(problems('x.json', withAction({ ...rel, defaults: { p: '' } })).length, 1);
});
const readmeLines = readFileSync(new URL('README.md', import.meta.url), 'utf8').split('\n');

test('README action counts match /api/connections for every connector', () => {
  for (const file of connectorFiles) {
    const link = `(connectors/${file})`;
    const row = readmeLines.find((line) => line.startsWith('|') && line.includes(link));
    assert.ok(row, `Missing README row for ${file}`);
    const count = row.slice(row.indexOf(link) + link.length).match(/^\s*\|[^|]*\|[^|]*\|\s*(\d+)(?=\s|\()/);
    assert.ok(count, `Missing README action count for ${file}`);
    const desc = JSON.parse(readFileSync(new URL(file, connectorsDir), 'utf8'));
    assert.equal(Number(count[1]), publicCapabilities(desc).filter((cap) => cap.returnsSecret !== true).length, file);
  }
});

test('the README commerce row names the 501 write stubs', () => {
  const row = readmeLines.find((line) => line.includes('(connectors/commerce.json)'));
  assert.match(row, /product_publish.*product_update.*501/);
});

// Chat's copy of studio (capabilities/studio.json) keeps its own ids (photo-editor, pdf-tools) and only opens links, so the
// check compares origin and links, not ids.
import { studioCopyProblems } from './studio-copy.mjs';
const gatewayStudio = JSON.parse(readFileSync(new URL('./connectors/studio.json', import.meta.url), 'utf8'));
const chatStudio = (links) => ({
  service: 'studio', origin: 'https://studio.flisk.si', auth: 'none',
  capabilities: [
    { id: 'photo-editor', title: 'Photo editor', link: links[0] },
    { id: 'pdf-tools', title: 'PDF tools', link: links[1] },
  ],
});
test('chat with its own ids and the adapter links has no problems', () => assert.deepEqual(studioCopyProblems(chatStudio(['https://studio.flisk.si/#editor', 'https://studio.flisk.si/#merge']), gatewayStudio), []));
test('chat ids are not compared with the gateway ids', () => assert.deepEqual(studioCopyProblems({ ...chatStudio(['https://studio.flisk.si/#editor']), capabilities: [] }, gatewayStudio), []));
test('a chat link the adapter does not answer is refused', () => {
  const found = studioCopyProblems(chatStudio(['https://studio.flisk.si/#editor', 'https://studio.flisk.si/#pdf']), gatewayStudio);
  assert.equal(found.length, 1);
  assert.match(found[0], /pdf-tools links to .*#pdf/);
});

// A write or spend shows the approver a readable line. host_start (spend) and host_stop (write) have no adapter approvalSummary
// yet, so the catalog summary template is their only approval line (the gateway stores it as pending.summary).
test('host_start and host_stop have a summary template for the approver', async () => {
  const { readFileSync } = await import('node:fs');
  const host = JSON.parse(readFileSync(new URL('./connectors/host.json', import.meta.url), 'utf8'));
  const risky = host.capabilities.filter((c) => c.access === 'write' || c.access === 'spend');
  assert.deepEqual(risky.map((c) => c.id).sort(), ['host_start', 'host_stop']);
  for (const c of risky) assert.equal(typeof c.summary, 'string', `${c.id} needs a summary template`);
  assert.deepEqual(problems('host.json', host), []);
});

// ADR 0102 is the record people configure the GitHub App from: its catalog and secret names must be the shipped ones.
test('ADR 0102 lists the shipped github-app catalog actions and the connectors secret and route names', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('.', import.meta.url));
  const adr = readFileSync(root + 'docs/adr/0102-migrate-github.md', 'utf8');
  const catalog = JSON.parse(readFileSync(root + 'connectors/github-app.json', 'utf8')).capabilities.map((c) => c.id);
  const catalogLine = adr.split('\n').find((line) => line.includes('Catalog `connectors/github-app.json`'));
  for (const id of catalog) assert.ok(catalogLine.includes(`\`${id}\``), `ADR 0102 catalog line is missing ${id}`);
  for (const gone of ['start_pr_run', 'installation_token']) assert.ok(!catalogLine.includes(gone), `ADR 0102 catalog line still names ${gone}`);
  assert.ok(!/connectors\.flisk\.si\/webhooks\/github(?!-app)/.test(adr), 'ADR 0102 names the webhook route as /webhooks/github; the shipped route is /webhooks/github-app');
  const connectorsSide = adr.split('\n').filter((line) => /connectors/.test(line) && /GITHUB_\w*WEBHOOK_SECRET/.test(line));
  for (const line of connectorsSide) assert.ok(!/(?<!APP_)GITHUB_WEBHOOK_SECRET/.test(line.replace(/[Cc]hat's `GITHUB_WEBHOOK_SECRET`/g, '')), `ADR 0102 names the connectors secret as GITHUB_WEBHOOK_SECRET: ${line.slice(0, 80)}`);
});

// ADR 0111 is the record the studio move is reviewed against: its studio row and catalog contract must match the shipped files.
test('ADR 0111 says studio has a path-only http line and the studio.js adapter, as shipped', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('.', import.meta.url));
  const adr = readFileSync(root + 'docs/adr/0111-migrate-voice-and-studio.md', 'utf8');
  const studio = JSON.parse(readFileSync(root + 'connectors/studio.json', 'utf8'));
  assert.ok(existsSync(root + 'worker/src/adapters/studio.js'), 'studio has an adapter');
  for (const c of studio.capabilities) assert.ok(c.http.startsWith('GET /'), `${c.id} http is a path only`);
  const row = adr.split('\n').find((line) => line.startsWith('| `studio` |'));
  assert.ok(row.includes('worker/src/adapters/studio.js'), 'ADR 0111 studio row names the studio.js adapter');
  assert.ok(!/no http/.test(row), 'ADR 0111 studio row still says studio has no http');
  const contract = adr.split('\n').find((line) => line.startsWith('- Catalog contract:'));
  assert.ok(!/`studio` and `grow` have no `http` and no adapter/.test(contract), 'ADR 0111 contract still says studio has no http and no adapter');
  assert.ok(/`grow` has no `http` and no adapter/.test(contract), 'ADR 0111 contract keeps grow with no http and no adapter');
});
test('public is allowed only on a read of a kind platform connector', () => {
  const platform = { ...good, service: 'x', kind: 'platform', auth: 'fleet-key', platformEnv: ['FLEET_SERVICE_SECRET'] };
  const pub = (extra) => ({ ...platform, capabilities: [{ ...good.capabilities[0], http: 'GET /v1/prices', input: {}, ...extra }] });
  assert.deepEqual(problems('x.json', pub({ public: true })), []);
  assert.ok(problems('x.json', { ...withAction({ public: true }) }).some((p) => /public is only true/.test(p)));
  assert.ok(problems('x.json', pub({ public: true, access: 'write', http: 'POST /v1/prices' })).some((p) => /public is only true/.test(p)));
  assert.ok(problems('x.json', pub({ public: 'yes' })).some((p) => /public is only true/.test(p)));
});

// The README's Check section must match what check-chat-copy.mjs runs: both studio and fleet comparisons.
import { readFileSync as readReadme } from 'node:fs';
import { fleetCopyProblems } from './fleet-copy.mjs';
test('README describes both studio and fleet copy checks', () => {
  const readme = readReadme(new URL('README.md', import.meta.url), 'utf8');
  assert.match(readme, /capabilities\/fleet\.json/);
  assert.match(readme, /studio/);
});

test('fleetCopyProblems: matching routes and chat subset pass', () => {
  const gw = { service: 'fleet-computers', capabilities: [{ id: 'pod_create', http: 'POST /v1/pods' }, { id: 'pod_run', http: 'POST /v1/pods/:id/exec' }, { id: 'pod_share', http: 'POST /v1/pods/:id/public' }] };
  const chat = { service: 'fleet', capabilities: [{ id: 'pod_create', http: 'POST /v1/pods' }, { id: 'pod_run', http: 'POST /v1/pods/:id/exec' }] };
  assert.deepEqual(fleetCopyProblems(chat, gw), []);
});

test('fleetCopyProblems: changed route fails', () => {
  const gw = { service: 'fleet-computers', capabilities: [{ id: 'pod_run', http: 'POST /v2/pods/:id/exec' }] };
  const chat = { service: 'fleet', capabilities: [{ id: 'pod_run', http: 'POST /v1/pods/:id/exec' }] };
  assert.ok(fleetCopyProblems(chat, gw).some((p) => /pod_run.*differs/.test(p)));
});

test('fleetCopyProblems: unknown chat id fails', () => {
  const gw = { service: 'fleet-computers', capabilities: [{ id: 'pod_create', http: 'POST /v1/pods' }] };
  const chat = { service: 'fleet', capabilities: [{ id: 'pod_legacy', http: 'POST /v1/legacy' }] };
  assert.ok(fleetCopyProblems(chat, gw).some((p) => /pod_legacy.*not in gateway/.test(p)));
});

test('web-search http routes match the adapter', () => {
  const ws = JSON.parse(readReadme(new URL('connectors/web-search.json', import.meta.url), 'utf8'));
  const adapter = readReadme(new URL('worker/src/adapters/web-search.js', import.meta.url), 'utf8');
  const byId = Object.fromEntries(ws.capabilities.map((c) => [c.id, c]));
  assert.equal(byId.search.http, 'GET https://search.flisk.si/api/search?q={query}');
  assert.match(adapter, /\/mcp/);
  for (const id of ['lookup', 'mentions', 'read']) {
    assert.equal(byId[id].adapterOnly, true, `${id} should be marked adapterOnly`);
    assert.equal(byId[id].http, undefined, `${id} should not invent a 404 relative http path`);
  }
});

test('public actions have distinct titles and a useWhen where names collide', () => {
  const dir = new URL('connectors/', import.meta.url);
  const byTitle = new Map();
  const byId = new Map();
  for (const f of ['maps.json', 'weather.json']) {
    const desc = JSON.parse(readReadme(new URL(f, dir), 'utf8'));
    for (const c of desc.capabilities || []) {
      if (c.returnsSecret === true) continue;
      assert.ok(!byTitle.has(c.title), `duplicate action title ${JSON.stringify(c.title)} in ${f} and ${byTitle.get(c.title)}`);
      byTitle.set(c.title, f);
      const list = byId.get(c.id) || [];
      list.push({ file: f, cap: c });
      byId.set(c.id, list);
    }
  }
  for (const [id, entries] of byId.entries()) {
    if (entries.length > 1) {
      for (const { file, cap } of entries) {
        assert.ok(typeof cap.useWhen === 'string' && cap.useWhen.length > 0, `${file}:${id} collides on id and needs useWhen`);
        assert.ok(typeof cap.notFor === 'string' && cap.notFor.length > 0, `${file}:${id} collides on id and needs notFor`);
      }
    }
  }
});

import { readFileSync as readFileSync2 } from 'node:fs';
// ADR 0121: Claude on the person's own computer is a connector of kind local, run by the app and never by the gateway.
const local = () => JSON.parse(readFileSync2(new URL('./connectors/claude-local.json', import.meta.url), 'utf8'));
test('claude-local is a good local connector', () => assert.deepEqual(problems('claude-local.json', local()), []));
test('a local connector is on loopback, uses local pairing and holds no secret', () => {
  const m = local();
  assert.match(problems('claude-local.json', { ...m, origin: 'https://inference.flisk.si' }).join(), /127\.0\.0\.1/);
  assert.match(problems('claude-local.json', { ...m, origin: 'http://192.168.1.5:17821' }).join(), /127\.0\.0\.1/);
  assert.match(problems('claude-local.json', { ...m, auth: 'none' }).join(), /local-pairing/);
  assert.match(problems('claude-local.json', { ...m, oauth: {} }).join(), /must not have oauth/);
  assert.match(problems('claude-local.json', { ...m, connect: 'x' }).join(), /must not have connect/);
  assert.match(problems('claude-local.json', { ...m, apiKey: 'sk-x' }).join(), /no secret or token/);
});
test('a local capability runs on the client, is read only without the agent and has no route', () => {
  const m = local();
  const one = (change) => ({ ...m, capabilities: [{ ...m.capabilities[0], ...change }] });
  assert.match(problems('claude-local.json', one({ runs: undefined })).join(), /runs on the client/);
  assert.match(problems('claude-local.json', one({ http: 'GET /x' })).join(), /no http route/);
  assert.match(problems('claude-local.json', one({ access: 'spend' })).join(), /read only/);
});
test('the login block names a flisk.si runner page and its models', () => {
  const m = local();
  assert.match(problems('claude-local.json', { ...m, login: { ...m.login, runner: 'https://evil.example/ai-login' } }).join(), /runner must be an https page on a flisk.si host/);
  assert.match(problems('claude-local.json', { ...m, login: { ...m.login, models: [] } }).join(), /models must be a non-empty list/);
  assert.match(problems('claude-local.json', { ...m, login: { ...m.login, models: [{ id: 'x' }] } }).join(), /needs id, name and description/);
});
// ADR 0122: the connector says which protocol, from which version and how to sign in. It never says what to run.
const cap = (m, id) => m.capabilities.find((c) => c.id === id);
const withCap = (id, change) => { const m = local(); Object.assign(cap(m, id), change); return problems('claude-local.json', m).join(); };
const withAgent = (change) => { const m = local(); return problems('claude-local.json', { ...m, agent: { ...m.agent, ...change } }).join(); };
test('claude-local has a code capability that writes through the agent', () => {
  const m = local();
  assert.deepEqual([cap(m, 'code').access, cap(m, 'code').uses, cap(m, 'code').runs], ['write', 'agent', 'client']);
  assert.deepEqual(m.agent, { protocol: 'claude-stream-json', minVersion: '2.1.295', signIn: 'claude auth login' });
});
test('a local write needs the agent, and spend stays refused', () => {
  assert.match(withCap('chat', { access: 'write' }), /read only/);
  assert.match(withCap('code', { uses: undefined }), /read only/);
  assert.match(withCap('code', { access: 'spend' }), /read only/);
  assert.match(withCap('code', { uses: 'shell' }), /uses is only "agent"/);
  const m = local();
  assert.match(problems('claude-local.json', { ...m, agent: undefined }).join(), /uses is only "agent"/);
  assert.match(problems('claude-local.json', { ...m, capabilities: [cap(m, 'chat')] }).join(), /needs a capability that uses it/);
  assert.match(problems('claude-local.json', { ...m, login: undefined }).join(), /needs a login block/);
});
test('an agent has a protocol, a minimum version and a sign-in line, and nothing else', () => {
  assert.match(withAgent({ protocol: undefined }), /agent\.protocol/);
  assert.match(withAgent({ minVersion: 'latest' }), /agent\.minVersion/);
  assert.match(withAgent({ signIn: 'claude --dangerously-skip-permissions' }), /agent\.signIn/);
  assert.match(withAgent({ signIn: 'claude auth login; sh' }), /agent\.signIn/);
  assert.match(withAgent({ permissionMode: 'x' }), /agent\.permissionMode is not a field/);
});
test('a local connector never says what to run', () => {
  for (const key of ['command', 'args', 'argv', 'env', 'keepEnv', 'tools', 'modes']) {
    assert.match(withAgent({ [key]: [] }), /does not say what to run/);
    assert.match(withCap('code', { [key]: [] }), /does not say what to run/);
  }
});
test('a model id cannot read as a flag', () => {
  const m = local();
  const models = [{ id: '--add-dir=/', name: 'x', description: 'x' }];
  assert.match(problems('claude-local.json', { ...m, login: { ...m.login, models } }).join(), /plain name/);
});
test('a gateway connector has no agent', () => {
  assert.match(problems('x.json', { ...good, agent: {} }).join(), /agent is only for kind local/);
  assert.match(problems('x.json', withAction({ uses: 'agent' })).join(), /uses is only for kind local/);
});
test('only a local connector may say runs, and a gateway connector still needs an https origin', () => {
  assert.match(problems('x.json', withAction({ runs: 'client' })).join(), /runs is only for kind local/);
  assert.match(problems('x.json', { ...good, origin: 'http://127.0.0.1:17821' }).join(), /https/);
});
