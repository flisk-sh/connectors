// The real github connector in front of a GitHub in memory, for an app that wants to try its side of "save a change" (ADR 0159 to 0161)
// while GITHUB_ENABLED is off on the live site. Everything runs in one process: no address, no key and no account is real, and nothing
// here is part of the Worker. Run `bun install && bun run build` in worker/ first, then:
//
//   import { githubStand } from '<connectors>/worker/test/github-stand.js';
//   const stand = await githubStand({ login: 'ann', repo: 'ann/shop', files: { 'index.html': '<h1>Shop</h1>\n' } });
//   stand.fetch       the fetch of connectors.flisk.si: give it to the app under test, whatever its CONNECTORS_ORIGIN is
//   stand.appSecret   the app's CONNECTORS_APP_SECRET
//   stand.pulls()     the pull requests it opened
//   stand.files(b)    path -> text on branch b (default: main)
//   stand.github      the GitHub itself, to move a branch or take a right away in between
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { handle } from '../src/index.js';
import { saveGrant } from '../src/vault.js';
import { createFakeD1 } from './fake-d1.js';
import { createGithub } from './fake-github.js';

export async function githubStand({ login = 'ann', repo = `${login}/shop`, files, app = 'chat' } = {}) {
  const github = createGithub({ repo, ...(files ? { files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path, { text, mode: '100644' }])) } : {}) });
  const appSecret = 'app-secret-for-tests';
  const env = {
    DB: createFakeD1(), VAULT_KEY: 'vault-key-for-tests-0123456789', APP_SECRETS: JSON.stringify({ [app]: appSecret }),
    GITHUB_ENABLED: 'true', GITHUB_CODE_APP_SLUG: 'flisk-stand', GITHUB_CODE_CLIENT_ID: 'stand', GITHUB_CODE_CLIENT_SECRET: 'stand-secret',
  };
  const deps = { now: () => Math.floor(Date.now() / 1000), catalog: createCatalog(CATALOG), fetch: github.fetch };
  await saveGrant(env.DB, env, login, 'github', { access: 'ghu_stand', refresh: 'ghr_stand', expires: deps.now() + 8 * 3600 }, deps.now());
  return {
    github, appSecret,
    fetch: (url, init) => handle(new Request(url, init), env, deps),
    pulls: () => github.pulls,
    files: (branch = github.info.default_branch) => Object.fromEntries(Object.entries(github.commits[github.branches[branch]].files).map(([path, f]) => [path, f.text])),
  };
}
