// ADR 0177: one press on Platform opens a pull request with the Analytics tag or GEL, through the real gateway, against a small GitHub.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createGithub } from './fake-github.js';
import { ENV as BASE, NOW } from './support.js';
import { createFakeD1 } from './fake-d1.js';
import { pair } from './signing-key.js';
import { defaultDeps, handle } from '../src/index.js';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { signServiceJwt } from '../src/service-jwt.js';
import { closeTo, saveGrant } from '../src/vault.js';
import { GEL_PATH, GEL_WORKFLOW } from '../src/gel-workflow.js';
import { saveArgs } from '../src/github-code.js';
import { tagOf, withTag } from '../src/platform-changes.js';

const KID = '202612271500';
const ORIGIN = 'https://connectors.flisk.si';
const platform = await pair();
const ENV = {
  ...BASE, PUBLIC_ORIGIN: ORIGIN, [`FS1_PUB_PLATFORM_${KID}`]: platform.pub,
  GITHUB_ENABLED: 'true', GITHUB_CODE_APP_SLUG: 'flisk-code-test', GITHUB_CODE_CLIENT_ID: 'Iv1.test', GITHUB_CODE_CLIENT_SECRET: 'app-secret-value',
};
const PAGE = '<!doctype html>\n<html>\n  <head>\n    <title>Shop</title>\n  </head>\n  <body></body>\n</html>\n';

const quiet = [];
beforeEach(() => quiet.push(...['log', 'warn'].map((m) => spyOn(console, m).mockImplementation(() => {}))));
afterEach(() => quiet.splice(0).forEach((s) => s.mockRestore()));

async function start({ files, connected = true } = {}) {
  const g = createGithub(files === undefined ? { files: { 'index.html': { text: PAGE, mode: '100644' } } } : { files });
  const db = createFakeD1();
  if (connected) await saveGrant(db, ENV, 'alice', 'github', { access: 'ghu_0', refresh: 'ghr_0', expires: NOW + 8 * 3600 }, NOW);
  const press = async (body = { repo: 'alice/shop', domain: 'shop.example.com' }, over = {}, path = '/service/analytics-tag') => {
    const jwt = await signServiceJwt({ iss: 'platform', kid: KID, aud: ORIGIN, login: 'alice', githubId: 42, action: 'analytics_tag_add', why: 'person', ...over }, platform.priv, NOW);
    const res = await handle(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) }),
      { ...ENV, DB: db }, { ...defaultDeps(), fetch: g.fetch, catalog: createCatalog(CATALOG), now: () => NOW });
    return { status: res.status, body: await res.json() };
  };
  const gel = (body = { repo: 'alice/shop' }) => press(body, { action: 'gel_add' }, '/service/gel');
  return { g, db, press, gel };
}

describe('the line', () => {
  test('goes on its own line before </head>, with the indentation and line ends of the file', () => {
    expect(withTag(PAGE, 'a.example.com')).toContain(`    <title>Shop</title>\n    ${tagOf('a.example.com')}\n  </head>`);
    expect(withTag('<head>\r\n</head>\r\n', 'a.si')).toBe(`<head>\r\n  ${tagOf('a.si')}\r\n</head>\r\n`);
    expect(withTag('<head><title>x</title></head>', 'a.si')).toBe(`<head><title>x</title>${tagOf('a.si')}</head>`);
  });
  test('is not guessed without exactly one </head>', () => {
    expect(withTag('<div></div>', 'a.si')).toBeNull();
    expect(withTag('</head></head>', 'a.si')).toBeNull();
  });
});

describe('one press', () => {
  test('opens a pull request that adds only the tag, and says Platform made it', async () => {
    const { g, press } = await start();
    const r = await press();
    expect(r).toEqual({ status: 200, body: { url: 'https://github.com/alice/shop/pull/1', path: 'index.html' } });
    expect(g.pulls[0]).toMatchObject({ title: 'Add Flisk Analytics', head: `flisk/analytics-tag-${g.first.slice(-12)}`, base: 'main' });
    expect(g.pulls[0].body).toContain('No AI model wrote this change');
    expect(g.commits[g.branches[`flisk/analytics-tag-${g.first.slice(-12)}`]].files['index.html'].text).toBe(withTag(PAGE, 'shop.example.com'));
    expect(g.branches.main).toBe(g.first);
  });
  test('a second press shows the first change and writes nothing', async () => {
    const { g, press } = await start();
    await press();
    const writes = g.writes().length;
    expect((await press()).body).toEqual({ earlier: true, url: 'https://github.com/alice/shop/compare/main...flisk/analytics-tag-' + g.first.slice(-12) + '?expand=1' });
    expect(g.writes().length).toBe(writes);
  });
  test('after main moved, a new press starts from the new code, past the branch of the old one', async () => {
    const { g, press } = await start();
    await press();
    const moved = g.commitTo('main', { 'a.txt': g.file('x') });
    expect((await press()).body.url).toBe('https://github.com/alice/shop/pull/2');
    expect(g.pulls[1].head).toBe(`flisk/analytics-tag-${moved.slice(-12)}`);
  });
  test.each([
    ['the tag is there', { 'index.html': { text: `<head>${tagOf('shop.example.com')}</head>`, mode: '100644' } }, { already: true, path: 'index.html' }],
    ['there is no page with a head', { 'src/a.js': { text: 'x', mode: '100644' } }, { found: false }],
  ])('writes nothing when %s', async (_, files, answer) => {
    const { g, press } = await start({ files });
    expect((await press()).body).toEqual(answer);
    expect(g.writes()).toEqual([]);
  });
  test('without GitHub connected it says where to connect', async () => {
    const r = await (await start({ connected: false })).press();
    expect(r).toMatchObject({ status: 409, body: { needs: 'https://account.flisk.si/' } });
  });
  test('an access that was signed out is not used', async () => {
    const { g, db, press } = await start();
    await closeTo(db, 'alice', 'github', 'chat', NOW);
    expect((await press()).status).toBe(409);
    expect(g.calls).toEqual([]);
  });
  test('a repository that was not chosen gets the page that chooses it', async () => {
    const { g, press } = await start();
    g.chosen = [];
    const r = await press();
    expect(r.status).toBe(403);
    expect(r.body.install).toBe('https://github.com/apps/flisk-code-test/installations/new');
    expect(g.writes()).toEqual([]);
  });
  test.each([{ repo: 'alice/shop', domain: '"><script>' }, { domain: 'shop.example.com' }, null])('refuses %j', async (body) => {
    const { g, press } = await start();
    expect((await press(body)).status).toBe(400);
    expect(g.calls).toEqual([]);
  });
  test.each([[{ action: 'agent_list' }], [{ why: 'approved' }], [{ githubId: undefined }]])('refuses a token with %j', async (over) => {
    const { g, press } = await start();
    expect((await press(undefined, over)).status).toBe(401);
    expect(g.calls).toEqual([]);
  });
});

describe('GEL', () => {
  const allow = (g) => { g.installs[0].permissions.workflows = 'write'; };
  test('one press opens a pull request with the one workflow, and nothing else', async () => {
    const { g, gel } = await start();
    allow(g);
    expect((await gel()).body).toEqual({ url: 'https://github.com/alice/shop/pull/1', path: GEL_PATH });
    const files = g.commits[g.branches[`flisk/gel-${g.first.slice(-12)}`]].files;
    expect(Object.keys(files).sort()).toEqual([GEL_PATH, 'index.html']);
    expect(files[GEL_PATH].text).toBe(GEL_WORKFLOW);
    expect(g.branches.main).toBe(g.first);
  });
  test('asks for the new permission when the person has not accepted it', async () => {
    const { g, gel } = await start();
    const r = await gel();
    expect(r.status).toBe(403);
    expect(r.body.error).toContain('accept the new permission');
    expect(r.body.install).toBeDefined();
    expect(g.writes()).toEqual([]);
  });
  test('writes nothing when it is there already', async () => {
    const { g, gel } = await start({ files: { [GEL_PATH]: { text: 'mine', mode: '100644' } } });
    allow(g);
    expect((await gel()).body).toEqual({ already: true, path: GEL_PATH });
    expect(g.writes()).toEqual([]);
  });
  test.each([
    ['other words', { path: GEL_PATH, content: `${GEL_WORKFLOW}# more` }],
    ['another workflow', { path: '.github/workflows/x.yml', content: GEL_WORKFLOW }],
    ['deleting it', { path: GEL_PATH, delete: true }],
  ])('no other change in .github gets through: %s', (_, file) => {
    expect(() => saveArgs({ repo: 'alice/shop', branch: 'flisk/x', base: 'a'.repeat(40), title: 't', files: [file] })).toThrow('.github');
  });
});
