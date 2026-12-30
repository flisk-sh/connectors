// One press on platform.flisk.si: a pull request that adds the Flisk Analytics tag, or GEL, to a repository the person chose (ADR 0177).
// Platform names the repository (and for the tag the domain), and nothing else. What goes into the file is written here, so a broken
// Platform can add our own tag or our own checks to a chosen repository and nothing more. It runs as a list_files, read_file and
// save_change of the person, through the same gateway, checks and pull request as every other change (ADR 0159 to 0161).
import { approvePending, runCall } from './gateway.js';
import { GEL_PATH, GEL_WORKFLOW } from './gel-workflow.js';
import { json } from './http.js';

export const BRANCH = 'flisk/analytics-tag';
export const GEL_BRANCH = 'flisk/gel';
// Where the <head> of a site usually is. The first of these with exactly one </head> gets the tag.
const PAGES = ['index.html', 'public/index.html', 'src/index.html', 'client/index.html', 'web/index.html', 'app/index.html', 'src/app.html'];
const LAYOUT = /^src\/layouts\/[^/]+\.astro$/;
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HEAD_END = /<\/head\s*>/gi;
export const ACCOUNT = 'https://account.flisk.si/';

export const tagOf = (domain) => `<script defer data-domain="${domain}" src="https://analytics.flisk.si/a.js"></script>`;

/** The page with the tag on its own line before </head>, or null when there is not exactly one </head>. */
export function withTag(text, domain) {
  const ends = [...text.matchAll(HEAD_END)];
  if (ends.length !== 1) return null;
  const at = ends[0].index;
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const before = text.slice(lineStart, at);
  if (before.trim()) return `${text.slice(0, at)}${tagOf(domain)}${text.slice(at)}`;
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  return `${text.slice(0, lineStart)}${before}  ${tagOf(domain)}${newline}${text.slice(lineStart)}`;
}

class Stop extends Error {
  constructor(out) {
    super('stop');
    this.out = out;
  }
}

// An answer of the gateway as words a person can act on. Platform shows `error`, and offers `install` or `needs` as the way on.
function refusal({ status, body }) {
  if (body?.error === 'not_connected' || body?.error === 'needs_reconnect') return json(409, { error: 'Connect GitHub in your Flisk Account first, then press again.', needs: ACCOUNT });
  const message = typeof body?.message === 'string' ? body.message : '';
  const install = /https:\/\/github\.com\/apps\/[a-z0-9-]+\/installations\/new/.exec(message)?.[0];
  if (install) return json(403, { error: message.replace(/ Choose it at https:\S+$/, ''), install });
  return json(status, { error: message || 'GitHub could not be asked. Try again.' });
}

// The calls of one press, as the person, through the gateway.
function session(ctx, claims, repo) {
  const call = async (action, args) => {
    const out = await runCall(ctx, claims, 'github', action, { repo, ...args });
    if (out.status !== 200 && out.status !== 202) throw new Stop(out);
    return out.body;
  };
  const list = async (branch) => (await call('list_files', branch ? { branch } : {})).result.data;
  const read = async (commit, path) => (await call('read_file', { commit, path })).result.data.text;
  return {
    list,
    read,
    /** The branch is named after the main commit it starts from. So a branch that is there is the change of an earlier press on this very
     * code: it is shown, and no second pull request is opened. When main has moved, there is a new branch, never a stale one. */
    async branchFor(main, name, path, has) {
      const branch = `${name}-${main.commit.slice(-12)}`;
      let earlier;
      try {
        earlier = await list(branch);
      } catch (err) {
        if (err instanceof Stop && err.out.status === 404) return { branch };
        throw err;
      }
      if (earlier.files.some((f) => f.path === path) && (await read(earlier.commit, path)).includes(has)) {
        return { shown: { earlier: true, url: `https://github.com/${repo}/compare/${encodeURIComponent(main.defaultBranch)}...${branch}?expand=1` } };
      }
      return { branch };
    },
    async save(change) {
      const { pending } = await call('save_change', change);
      // The press on Platform is the yes, and it is for exactly this change (ADR 0177).
      const done = await approvePending(ctx, claims, pending.id);
      if (done.status !== 200) throw new Stop(done);
      const saved = done.body.result.data;
      return saved.pullRequest?.url ?? saved.openPullRequestAt;
    },
  };
}

async function addTag(github, { domain }) {
  const main = await github.list();
  const paths = new Set(main.files.map((f) => f.path));
  const candidates = [...PAGES.filter((p) => paths.has(p)), ...main.files.map((f) => f.path).filter((p) => LAYOUT.test(p)).slice(0, 5)];
  let found = null;
  for (const path of candidates) {
    const text = await github.read(main.commit, path);
    if (text.includes('analytics.flisk.si/a.js')) return { already: true, path };
    const next = found ? null : withTag(text, domain);
    if (next) found = { path, content: next };
  }
  if (!found) return { found: false };
  const { branch, shown } = await github.branchFor(main, BRANCH, found.path, 'analytics.flisk.si/a.js');
  if (shown) return shown;
  const url = await github.save({
    branch, base: main.commit, title: 'Add Flisk Analytics',
    summary: `Adds the Flisk Analytics tag for ${domain} to ${found.path}. It uses no cookies. Visits are counted once this is merged and online, and ${domain} is added at analytics.flisk.si.`,
    files: [found],
  });
  return { url, path: found.path };
}

async function addGel(github) {
  const main = await github.list();
  if (main.files.some((f) => f.path === GEL_PATH)) return { already: true, path: GEL_PATH };
  const { branch, shown } = await github.branchFor(main, GEL_BRANCH, GEL_PATH, 'flisk-sh/gel/');
  if (shown) return shown;
  const url = await github.save({
    branch, base: main.commit, title: 'Add GEL checks',
    summary: 'Adds GEL, which checks every pull request. The workflow has read rights only and uses no secret.',
    files: [{ path: GEL_PATH, content: GEL_WORKFLOW }],
  });
  return { url, path: GEL_PATH };
}

async function answer(ctx, person, repo, work) {
  // Signed out of an app means the access stays for the person's agents only (ADR 0128), so it is not used from here.
  const row = await ctx.db.prepare("SELECT closed_to FROM grants WHERE login = ? AND connector = 'github'").bind(person.login).first();
  if (row?.closed_to) return refusal({ status: 409, body: { error: 'not_connected' } });
  const claims = { app: 'platform', login: person.login, githubId: person.githubId, scopes: ['read', 'write', 'approve'] };
  try {
    return json(200, await work(session(ctx, claims, repo)));
  } catch (err) {
    if (err instanceof Stop) return refusal(err.out);
    throw err;
  }
}

/** POST {repo, domain} for a person Platform vouched for. */
export async function analyticsTag(req, ctx, person) {
  const body = await req.json().catch(() => null);
  const domain = typeof body?.domain === 'string' ? body.domain.toLowerCase() : '';
  if (typeof body?.repo !== 'string' || !DOMAIN.test(domain)) return json(400, { error: 'Send the repository and the domain of the site.' });
  return answer(ctx, person, body.repo, (github) => addTag(github, { domain }));
}

/** POST {repo} for a person Platform vouched for. */
export async function gelChecks(req, ctx, person) {
  const body = await req.json().catch(() => null);
  if (typeof body?.repo !== 'string') return json(400, { error: 'Send the repository.' });
  return answer(ctx, person, body.repo, addGel);
}
