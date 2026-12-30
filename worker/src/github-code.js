// Reading and changing the code of a repository the person chose, as that person (ADR 0159, 0160, 0161). Part of the github connector:
// adapters/github.js hands it list_files, read_file and save_change.
//
// save_change is the only thing here that writes, and it writes one way: one commit on a flisk/ branch, and a pull request. It never
// merges, forces, deletes a branch or touches the default branch, whoever asks. checkWrite runs when the change is asked for and makes
// what the person reads; the same checks run again when it is approved, because GitHub may have moved on in between.
import { lineDiff, CELL_BUDGET } from './line-diff.js';
import { UNSAFE_SUMMARY_CHARS } from './unsafe-chars.js';
import { GEL_PATH, GEL_WORKFLOW } from './gel-workflow.js';

const API = 'https://api.github.com';
const TIMEOUT_MS = 8000;
// Chat waits 60 seconds for a save (its ADR 0028). Everything before the branch moves has to be done in the first of these, and the pull
// request may take what is left of the second: a slow GitHub then ends in "nothing was saved", and not in a change nobody was told about.
const SAVE_LIMITS = { prepareMs: 28_000, allMs: 42_000 };

export const FILES_LISTED = 5000;
export const READ_BYTES = 256 * 1024;
export const SAVE_FILES = 30;
export const SAVE_BYTES = 512 * 1024;
// The files as JSON are longer than the text in them (a line break is two characters), and the request itself ends at 1 MB.
export const SAVE_ARGS_BYTES = 900 * 1024;
const OLD_FILE_BYTES = 1024 * 1024;
const TITLE_MAX = 120;
const SUMMARY_MAX = 4000;
const PAGES = 10;
const AT_ONCE = 6;

const enc = new TextEncoder();
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const bad = (message) => fail(400, message);

const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const BRANCH = /^flisk\/[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const SKIPS_CHECKS = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks\s*:/i;

// Files that hold keys, by name. An example file (.env.example) holds none.
const KEY_FILE = /^(?:\.env(?:\..+)?|\.dev\.vars(?:\..+)?|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|key|p12|pfx|keystore|jks))$/i;
const EXAMPLE_FILE = /^\.(?:env|dev\.vars)\.(?:example|sample|template)$/i;
// Keys by their own form. Not complete: it stops the common accident, and the person still reads the change.
const KEY_TEXT = [
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bsk-(?:ant|proj)-[A-Za-z0-9_-]{20,}/,
  /\b[rs]k_live_[A-Za-z0-9]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
];

function repoOf(input) {
  if (typeof input.repo !== 'string' || !REPO.test(input.repo) || input.repo.split('/').some((p) => /^\.+$/.test(p))) throw bad('repo must be owner/repo');
  return input.repo;
}
function commitOf(v, name) {
  if (typeof v !== 'string' || !COMMIT.test(v)) throw bad(`${name} must be the full commit that list_files answered with`);
  return v;
}
// A path inside the repository, written one way only, so that a rule about a folder cannot be walked around.
function pathOf(v) {
  if (typeof v !== 'string' || !v || v.length > 400) throw bad('path must be the path of a file in the repository');
  // eslint-disable-next-line no-control-regex
  if (LONE_SURROGATE.test(v) || v.search(UNSAFE_SUMMARY_CHARS) >= 0 || v.includes('\\')) throw bad('a path holds characters that are not allowed');
  const parts = v.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) throw bad('path must be written plainly, such as src/app.js');
  if (parts.some((p) => p.toLowerCase() === '.git')) throw bad('.git cannot be read or changed');
  const name = parts.at(-1);
  if (KEY_FILE.test(name) && !EXAMPLE_FILE.test(name)) throw bad(`${v.slice(0, 120)} is a file for keys, so Flisk does not read or change it`);
  return v;
}

const oneLine = (s) => s.replace(UNSAFE_SUMMARY_CHARS, ' ').replace(/ {2,}/g, ' ').trim();

/** The checked arguments of save_change, in one form: what is stored, shown, approved and run is the same. Throws a 400. */
export function saveArgs(args) {
  const input = args && typeof args === 'object' ? args : {};
  const repo = repoOf(input);
  if (typeof input.branch !== 'string' || !BRANCH.test(input.branch)) throw bad('branch must start with flisk/ and hold only a to z, 0 to 9 and -, such as flisk/new-price');
  const base = commitOf(input.base, 'base');
  if (typeof input.title !== 'string' || LONE_SURROGATE.test(input.title)) throw bad('title must say in one line what changes');
  const title = oneLine(input.title);
  if (!title || Array.from(title).length > TITLE_MAX) throw bad(`title must be 1 to ${TITLE_MAX} characters`);
  if (SKIPS_CHECKS.test(title)) throw bad('the title must not switch off the checks of the repository');
  const summary = input.summary === undefined || input.summary === null ? '' : input.summary;
  if (typeof summary !== 'string' || summary.length > SUMMARY_MAX || LONE_SURROGATE.test(summary)) throw bad(`summary must be text of at most ${SUMMARY_MAX} characters`);
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > SAVE_FILES) throw bad(`files must be a list of 1 to ${SAVE_FILES} files`);

  let bytes = 0;
  const seen = new Set();
  const files = input.files.map((f) => {
    if (!f || typeof f !== 'object') throw bad('each file needs a path, and content or delete: true');
    const path = pathOf(f.path);
    // One file is allowed, with exactly these words (ADR 0177).
    const isGel = path === GEL_PATH && f.content === GEL_WORKFLOW;
    if (!isGel && path.split('/')[0].toLowerCase() === '.github') throw bad('files in .github cannot be changed from here: they decide what runs with the keys of the repository');
    if (seen.has(path)) throw bad(`${path.slice(0, 120)} is in the list twice`);
    seen.add(path);
    if (f.delete === true) {
      if (f.content !== undefined) throw bad('a file has either content or delete: true');
      return { path, delete: true };
    }
    if (typeof f.content !== 'string' || LONE_SURROGATE.test(f.content) || f.content.includes('\0')) throw bad(`${path.slice(0, 120)}: content must be text`);
    if (KEY_TEXT.some((k) => k.test(f.content))) throw bad(`${path.slice(0, 120)} seems to hold a key or a password. Take it out and keep it outside the code`);
    bytes += enc.encode(f.content).byteLength;
    return { path, content: f.content };
  });
  if (bytes > SAVE_BYTES) throw bad(`the files are larger than ${SAVE_BYTES / 1024} KB together`);
  return { repo, branch: input.branch, base, title, ...(summary.trim() ? { summary } : {}), files };
}

/** The line kept with a waiting change, and after it when the files themselves are gone. */
export function saveSummary(args) {
  const { repo, branch, title, files } = saveArgs(args);
  return `Save ${files.length} ${files.length === 1 ? 'file' : 'files'} to ${repo}, branch ${branch}, as a pull request: ${title} (${files.map((f) => f.path).join(', ')})`;
}

// ---- GitHub ----

const limited = (h) => h.get('x-ratelimit-remaining') === '0' || !!h.get('retry-after');

// One request. 401, a rate limit and a timeout throw what the gateway knows; every other status goes back to the caller.
async function gh(ctx, path, { method = 'GET', body, raw = false } = {}) {
  let res;
  try {
    res = await ctx.fetch(`${API}${path}`, {
      method,
      headers: {
        accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'flisk-connectors',
        authorization: `Bearer ${ctx.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'manual',
      signal: ctx.until ? AbortSignal.any([ctx.until, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = !res.ok ? null : raw ? new Uint8Array(await res.arrayBuffer()) : await res.json();
    if (res.status === 401) throw fail(401, 'GitHub refused the sign-in');
    if (res.status === 429 || (res.status === 403 && limited(res.headers))) {
      const retryAfter = res.headers.get('retry-after');
      throw fail(429, 'GitHub is limiting requests right now. Try again in a minute.', retryAfter ? { retryAfter } : {});
    }
    return { status: res.status, ok: res.ok, data };
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw fail(504, 'GitHub did not answer in time');
    if (typeof err?.status === 'number') throw err;
    throw fail(502, 'GitHub could not be reached');
  }
}

const unexpected = (r, what) => fail(502, `GitHub answered ${r.status} for ${what}`);
const chooseAt = (env) => (/^[a-z0-9-]{1,100}$/.test(env?.GITHUB_CODE_APP_SLUG || '') ? ` Choose it at https://github.com/apps/${env.GITHUB_CODE_APP_SLUG}/installations/new` : '');

async function repository(ctx, repo) {
  const r = await gh(ctx, `/repos/${repo}`);
  // A renamed or moved repository answers a redirect, which is not followed: the person must see the name that is changed.
  if (r.status === 404 || (r.status >= 300 && r.status < 400)) throw fail(404, `${repo} was not found, or Flisk may not see it yet.${chooseAt(ctx.env)}`);
  if (r.status === 403) throw fail(403, `GitHub does not let Flisk read ${repo}.${chooseAt(ctx.env)}`);
  if (!r.ok || typeof r.data?.default_branch !== 'string') throw unexpected(r, 'the repository');
  return r.data;
}

// The tree of one commit: path -> {mode, type, sha, size}.
async function treeOf(ctx, repo, commit) {
  const c = await gh(ctx, `/repos/${repo}/git/commits/${commit}`);
  if (c.status === 404 || c.status === 422) throw bad('that commit is not in the repository');
  if (!c.ok || !COMMIT.test(c.data?.tree?.sha || '')) throw unexpected(c, 'the commit');
  const t = await gh(ctx, `/repos/${repo}/git/trees/${c.data.tree.sha}?recursive=1`);
  if (!t.ok || !Array.isArray(t.data?.tree)) throw unexpected(t, 'the files');
  return { tree: c.data.tree.sha, truncated: t.data.truncated === true, entries: t.data.tree };
}

const refOf = (repo, branch) => `/repos/${repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
// The commit a branch points at, or null when there is no such branch.
async function headOf(ctx, repo, branch) {
  const r = await gh(ctx, refOf(repo, branch));
  if (r.status === 404) return null;
  if (r.status === 409) throw fail(404, `${repo} is empty: it needs a first commit`);
  if (!r.ok || !COMMIT.test(r.data?.object?.sha || '')) throw unexpected(r, 'the branch');
  return r.data.object.sha;
}

async function listFiles(ctx, input) {
  const repo = repoOf(input);
  if (input.branch !== undefined && (typeof input.branch !== 'string' || !/^[\w./-]{1,200}$/.test(input.branch) || input.branch.split('/').some((p) => /^\.*$/.test(p)))) throw bad('branch must be the name of a branch');
  const info = await repository(ctx, repo);
  await mustBeChosen(ctx, repo);
  const branch = input.branch ?? info.default_branch;
  const commit = await headOf(ctx, repo, branch);
  if (!commit) throw fail(404, `there is no branch ${branch} in ${repo}`);
  const { entries, truncated } = await treeOf(ctx, repo, commit);
  const files = entries.filter((e) => e.type === 'blob' && e.mode !== '120000').map((e) => ({ path: e.path, bytes: e.size ?? null }));
  return { repo, private: info.private === true, defaultBranch: info.default_branch, branch, commit, files: files.slice(0, FILES_LISTED), incomplete: truncated || files.length > FILES_LISTED };
}

// Text, or null when the bytes are not UTF-8 text.
function textOf(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

async function readFile(ctx, input) {
  const repo = repoOf(input);
  const commit = commitOf(input.commit, 'commit');
  const path = pathOf(input.path);
  await mustBeChosen(ctx, repo);
  const r = await gh(ctx, `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${commit}`, { raw: true });
  if (r.status === 404) throw fail(404, `${path} is not in ${repo} at that commit, or Flisk may not see the repository yet.${chooseAt(ctx.env)}`);
  if (!r.ok) throw unexpected(r, 'the file');
  if (r.data.byteLength > READ_BYTES) throw bad(`${path.slice(0, 120)} is larger than ${READ_BYTES / 1024} KB`);
  const text = textOf(r.data);
  if (text === null) throw bad(`${path.slice(0, 120)} is not a text file`);
  return { repo, commit, path, text };
}

// Did the person let Flisk into this repository? Asked before every read and every change. GitHub itself would let the key read any public
// repository, but the promise to the person is one: only what you chose. Before a change it also means that nobody approves one that
// GitHub would refuse.
async function mustBeChosen(ctx, repo, workflow = false) {
  const owner = repo.split('/')[0].toLowerCase();
  const no = fail(403, `${repo} is not one of the repositories you chose for Flisk.${chooseAt(ctx.env)}`);
  const r = await gh(ctx, '/user/installations?per_page=100');
  if (!r.ok || !Array.isArray(r.data?.installations)) throw unexpected(r, 'your repositories');
  const at = r.data.installations.find((i) => String(i?.account?.login).toLowerCase() === owner && !i.suspended_at);
  if (!at || at.permissions?.contents !== 'write' || at.permissions?.pull_requests !== 'write') throw no;
  // A right the app got later counts only once the person has accepted it.
  if (workflow && at.permissions?.workflows !== 'write') throw fail(403, `Flisk may not add a workflow file for ${owner} yet: accept the new permission at GitHub.${chooseAt(ctx.env)}`);
  if (at.repository_selection === 'all') return;
  for (let page = 1; page <= PAGES; page++) {
    const l = await gh(ctx, `/user/installations/${Number(at.id)}/repositories?per_page=100&page=${page}`);
    if (!l.ok || !Array.isArray(l.data?.repositories)) throw unexpected(l, 'your repositories');
    if (l.data.repositories.some((x) => String(x?.full_name).toLowerCase() === repo.toLowerCase())) return;
    if (l.data.repositories.length < 100) break;
  }
  throw no;
}

// Everything that must be true for a save, asked of GitHub. Returns what the save needs.
async function ready(ctx, change) {
  const { repo, branch, base } = change;
  const info = await repository(ctx, repo);
  if (info.archived === true) throw fail(403, `${repo} is archived, so nothing can be changed in it`);
  if (info.permissions && info.permissions.push !== true) throw fail(403, `your GitHub account may not write to ${repo}`);
  if (branch === info.default_branch) throw bad('Flisk never saves to the main branch of a repository');
  await mustBeChosen(ctx, repo, change.files.some((f) => f.path === GEL_PATH));
  const head = await headOf(ctx, repo, branch);
  if (head && head !== base) throw fail(409, `${branch} has changed since these files were read. Read them again and redo the change`);
  if (!head) {
    // A new branch may start only from what is on the main branch already. Otherwise the pull request would carry commits nobody was shown.
    const c = await gh(ctx, `/repos/${repo}/compare/${encodeURIComponent(info.default_branch)}...${base}?per_page=1`);
    if (c.status === 404) throw bad('base is not in the repository');
    if (!c.ok) throw unexpected(c, 'the starting commit');
    if (!['identical', 'behind'].includes(c.data?.status)) throw bad('a new branch must start from a commit of the main branch');
  }
  const { tree, truncated, entries } = await treeOf(ctx, repo, base);
  if (truncated) throw bad('this repository has too many files to change it from here');
  const byPath = new Map(entries.map((e) => [e.path, e]));
  for (const f of change.files) {
    const old = byPath.get(f.path);
    if (f.delete && !old) throw bad(`${f.path.slice(0, 120)} is not there, so it cannot be deleted`);
    if (old && (old.type !== 'blob' || old.mode === '120000')) throw bad(`${f.path.slice(0, 120)} is a folder, a link or another repository, not a file`);
    const parts = f.path.split('/');
    for (let n = 1; n < parts.length; n++) {
      const parent = byPath.get(parts.slice(0, n).join('/'));
      if (parent && parent.type !== 'tree') throw bad(`${f.path.slice(0, 120)} is inside something that is not a folder`);
    }
  }
  return { info, head, tree, byPath };
}

// Runs work over a list, a few at a time, in order.
async function each(list, work) {
  const out = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
    while (next < list.length) { const at = next++; out[at] = await work(list[at]); }
  }));
  return out;
}

// A character that can make code look different from what it does. A tab and line breaks are ordinary in code.
const hides = (text) => text.replace(/[\t\n\r]/g, '').replace(/^\ufeff/, '').search(UNSAFE_SUMMARY_CHARS) >= 0;

/** What the person reads before they say yes: every file, with every line that changes. Made here, from the files that will be saved. */
export async function previewSave(ctx, args) {
  const change = saveArgs(args);
  const { info, head, byPath } = await ready(ctx, change);
  const before = await each(change.files, async (f) => {
    const old = byPath.get(f.path);
    if (!old) return '';
    if (old.size > OLD_FILE_BYTES) return null;
    const r = await gh(ctx, `/repos/${change.repo}/git/blobs/${old.sha}`, { raw: true });
    if (!r.ok) throw unexpected(r, 'a file');
    return textOf(r.data);
  });
  const budget = { left: CELL_BUDGET };
  const files = change.files.map((f, at) => {
    const old = before[at];
    const status = f.delete ? 'deleted' : byPath.has(f.path) ? 'changed' : 'added';
    if (old === null) {
      if (!f.delete) throw bad(`${f.path.slice(0, 120)} is not a small text file, so it cannot be changed from here`);
      return { path: f.path, status, added: 0, removed: 0, patch: null };
    }
    const after = f.delete ? '' : f.content;
    if (status === 'changed' && old === after) throw bad(`${f.path.slice(0, 120)} is the same as before. Leave it out`);
    return { path: f.path, status, ...lineDiff(old, after, budget), ...(hides(after) ? { hiddenCharacters: true } : {}) };
  });
  return { repo: change.repo, private: info.private === true, branch: change.branch, newBranch: !head, into: info.default_branch, title: change.title, files };
}

const ghUrl = (u) => (typeof u === 'string' && u.startsWith('https://github.com/') ? u : null);
// Text of a model in a pull request must not call people: GitHub writes to everybody after an @.
const quiet = (s) => s.replace(/@(?=[A-Za-z0-9])/g, '@\u200b');

async function openPull(ctx, change, into) {
  const { repo, branch } = change;
  const owner = repo.split('/')[0];
  const list = await gh(ctx, `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=1`);
  if (list.ok && Array.isArray(list.data) && list.data[0]) return { number: list.data[0].number, url: ghUrl(list.data[0].html_url), isNew: false };
  const how = ctx.app === 'platform'
    ? 'Made with Flisk Platform, after the person pressed for it. No AI model wrote this change.'
    : 'Made with Flisk Chat. The text above was written by an AI model; the person who opened this saw and approved the changed lines.';
  const body = `${change.summary ? `${quiet(change.summary)}\n\n` : ''}${how}`;
  const made = await gh(ctx, `/repos/${repo}/pulls`, { method: 'POST', body: { title: quiet(change.title), head: branch, base: into, body } });
  return made.ok ? { number: made.data.number, url: ghUrl(made.data.html_url), isNew: true } : null;
}

async function saveChange(given, args) {
  const limits = given.limits ?? SAVE_LIMITS;
  const all = AbortSignal.timeout(limits.allMs);
  const ctx = { ...given, until: AbortSignal.timeout(limits.prepareMs) };
  const change = saveArgs(args);
  const { repo, branch, base } = change;
  const { info, head, tree, byPath } = await ready(ctx, change);
  const t = await gh(ctx, `/repos/${repo}/git/trees`, {
    method: 'POST',
    body: {
      base_tree: tree,
      // A file keeps its mode, so a script stays runnable.
      tree: change.files.map((f) => ({ path: f.path, type: 'blob', mode: byPath.get(f.path)?.mode ?? '100644', ...(f.delete ? { sha: null } : { content: f.content }) })),
    },
  });
  if (!t.ok) throw t.status === 403 || t.status === 404 ? fail(403, `Flisk may not change ${repo}.${chooseAt(ctx.env)}`) : unexpected(t, 'the new files');
  const c = await gh(ctx, `/repos/${repo}/git/commits`, { method: 'POST', body: { message: `${change.title}\n\nMade with Flisk ${ctx.app === 'platform' ? 'Platform' : 'Chat'}`, tree: t.data.sha, parents: [base] } });
  if (!c.ok) throw unexpected(c, 'the commit');
  const commit = c.data.sha;
  // Until here nothing is visible in the repository. force: false, so GitHub refuses when somebody saved in between.
  // This one call has its own 8 seconds: cut short, nobody would know whether it happened.
  const moved = head
    ? await gh(given, `/repos/${repo}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit, force: false } })
    : await gh(given, `/repos/${repo}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: commit } });
  if (moved.status === 422 || moved.status === 409) throw fail(409, `${branch} could not be saved: it changed in the meantime, or a rule of the repository refuses it. Nothing was saved`);
  if (moved.status === 403 || moved.status === 404) throw fail(403, `GitHub refused to save to ${repo}. Nothing was saved`);
  if (!moved.ok) throw unexpected(moved, 'the branch');
  // The change is saved. A pull request that cannot be opened now must not read as a failed save: the person gets the page that opens it.
  const pull = await openPull({ ...given, until: all }, change, info.default_branch).catch(() => null);
  return {
    saved: true, repo, branch, commit, commitUrl: `https://github.com/${repo}/commit/${commit}`,
    pullRequest: pull,
    ...(pull ? {} : { openPullRequestAt: `https://github.com/${repo}/compare/${encodeURIComponent(info.default_branch)}...${branch}?expand=1` }),
  };
}

// The switch for all three, also for a person who connected before it was turned off.
function mustBeOn(env) {
  if (env?.GITHUB_ENABLED !== 'true') throw fail(503, 'changing code on GitHub is not switched on yet');
}

/** ctx: {fetch, token, env} */
export async function codeCall(action, ctx, input) {
  mustBeOn(ctx.env);
  if (action === 'list_files') return listFiles(ctx, input);
  if (action === 'read_file') return readFile(ctx, input);
  if (action === 'save_change') return saveChange(ctx, input);
  throw bad(`unknown github action: ${action}`);
}
export async function codeCheck(ctx, input) {
  mustBeOn(ctx.env);
  return { preview: await previewSave(ctx, input) };
}
