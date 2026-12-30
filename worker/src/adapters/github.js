// GitHub as the signed-in user (kind oauth, ADR 0102). Ported from chat's src/connectors.js (runGithub, myPulls, findRepo,
// checksLine, showItem), src/github.js (the token, canPush) and src/plugin-github.js (the phrase grammar lives in client/github.js).
// Results are structured data, never Markdown: chat renders the card. The token is the user's own, from the vault, and is
// only sent to api.github.com. The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

import { SAVE_ARGS_BYTES, codeCall, codeCheck, saveArgs, saveSummary } from '../github-code.js';

const API = 'https://api.github.com';
export const GITHUB_SCOPE = 'public_repo';
const TIMEOUT_MS = 8000;
const LIST_LIMIT = 10;
const BODY_LIMIT = 1000;
const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const FAILED = ['failure', 'timed_out', 'cancelled', 'action_required'];

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

// owner/repo, and neither part may be "." or "..", which would walk out of /repos/ on the GitHub API.
export const validRepo = (r) => typeof r === 'string' && REPO.test(r) && r.split('/').every((x) => !/^\.+$/.test(x));

// A pull request or issue number, as a number or a string of digits, 1 to 9999999. Otherwise null.
export function numberOf(v) {
  const n = typeof v === 'string' && /^\d{1,7}$/.test(v.trim()) ? Number(v) : v;
  return Number.isInteger(n) && n >= 1 && n <= 9999999 ? n : null;
}

// GitHub login characters only (the value goes into search queries).
export const cleanLogin = (l) => String(l || '').replace(/[^A-Za-z0-9-]/g, '');

// Cut by code point, so an emoji (a surrogate pair) is never split into a lone surrogate.
const clip = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');
const cpLength = (s) => Array.from(String(s ?? '')).length;
const ghUrl = (u) => (typeof u === 'string' && u.startsWith('https://github.com/') ? u : null);
const repoOf = (item) => String(item?.repository_url || '').split('/repos/')[1] || '';

// One GET. A 401 from upstream is thrown with status 401 (the gateway refreshes the token once, then asks to reconnect).
// Any other status comes back to the caller, which decides what it means.
async function ghGet(fetchImpl, token, path) {
  let res;
  try {
    res = await fetchImpl(`${API}${path}`, {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'flisk-connectors',
        authorization: `Bearer ${token}`,
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // The deadline passed (AbortSignal.timeout, or an abort): a 504 upstream timeout, never the raw DOMException text.
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw Object.assign(new Error('upstream timeout'), { status: 504 });
    throw err;
  }
  if (res.status === 401) throw Object.assign(new Error('GitHub refused the sign-in'), { status: 401 });
  return { status: res.status, data: res.ok ? await res.json().catch(() => null) : null, headers: res.headers };
}

// A 200 whose body is not the JSON we asked for is no answer at all, so it is reported as one (no status code).
const searchStatus = (r) => (r.status === 200 && Array.isArray(r.data?.items) ? 200 : r.status === 200 ? 0 : r.status);

// A 403 is a rate limit only when GitHub says so: the remaining quota is 0, or it sent a retry-after. Any other 403 is a refusal.
const rateLimited = (headers) => !!headers && (headers.get('x-ratelimit-remaining') === '0' || !!headers.get('retry-after'));

// The error for an upstream answer that is not 200. Gateway turns a plain Error into 502 upstream, so the status is carried:
// a rate limit is 429 (with the retry-after GitHub sent, when it sent one), a refusal is 403, and the rest stay plain.
function failed(status, what, headers = null) {
  if (status === 404) return Object.assign(new Error(`${what} was not found. Only repositories the user can see are read.`), { status: 404 });
  if (status === 429 || (status === 403 && rateLimited(headers))) {
    const retryAfter = headers?.get('retry-after');
    return Object.assign(new Error('GitHub is limiting requests right now. Try again in a minute.'), {
      status: 429,
      ...(retryAfter ? { retryAfter } : {}),
    });
  }
  if (status === 403) {
    return Object.assign(new Error('GitHub refused access. The repository may be private, or the signed-in account may not have access to it.'), { status: 403 });
  }
  return new Error(`GitHub could not answer just now (${status || 'no answer'}).`);
}

export async function viewerLogin(fetchImpl, token) {
  const r = await ghGet(fetchImpl, token, '/user');
  if (r.status !== 200 || !r.data?.login) throw failed(r.status, 'Your GitHub account', r.headers);
  return cleanLogin(r.data.login);
}

function shapeItem(n) {
  return {
    repo: repoOf(n),
    number: n.number,
    title: clip(n.title, 200),
    url: ghUrl(n.html_url),
    draft: !!n.draft,
    state: n.state ?? null,
    updatedAt: n.updated_at ?? null,
  };
}

async function myPullRequests(fetchImpl, token) {
  const login = await viewerLogin(fetchImpl, token);
  const search = (extra) => ghGet(fetchImpl, token, `/search/issues?q=${encodeURIComponent(`is:pr is:open ${extra}`)}&sort=updated&per_page=${LIST_LIMIT}`);
  const [mine, review] = await Promise.all([search(`author:${login}`), search(`review-requested:${login}`)]);
  if (searchStatus(mine) !== 200) throw failed(searchStatus(mine), 'Your pull requests', mine.headers);
  // A failed "waiting for your review" search is not fatal: the authored list still answers.
  const items = (r) => (r.status === 200 && Array.isArray(r.data?.items) ? r.data.items.slice(0, LIST_LIMIT).map(shapeItem) : []);
  return { login, authored: items(mine), reviewRequested: items(review) };
}

// The check-run totals of one commit. Null when GitHub has none or cannot answer (the pull request still answers).
async function checksOf(fetchImpl, token, repo, sha) {
  const r = await ghGet(fetchImpl, token, `/repos/${repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`);
  const runs = r.status === 200 && Array.isArray(r.data?.check_runs) ? r.data.check_runs : [];
  if (!runs.length) return null;
  const done = runs.filter((c) => c.status === 'completed');
  const failing = done.filter((c) => FAILED.includes(c.conclusion)).length;
  return { passing: done.length - failing, failing, running: runs.length - done.length };
}

async function getPullRequest(fetchImpl, token, repo, number) {
  const r = await ghGet(fetchImpl, token, `/repos/${repo}/pulls/${number}`);
  if (r.status !== 200 || !r.data) throw failed(r.status, `${repo}#${number}`, r.headers);
  const d = r.data;
  return {
    repo,
    number: d.number,
    title: clip(d.title, 200),
    url: ghUrl(d.html_url),
    state: d.merged ? 'merged' : d.state,
    draft: !!d.draft,
    author: d.user?.login ?? null,
    base: d.base?.ref ?? null,
    head: d.head?.ref ?? null,
    labels: (Array.isArray(d.labels) ? d.labels : []).slice(0, 6).map((l) => clip(l.name, 60)),
    additions: d.additions ?? null,
    deletions: d.deletions ?? null,
    changedFiles: d.changed_files ?? null,
    comments: d.comments ?? 0,
    reviewComments: d.review_comments ?? 0,
    updatedAt: d.updated_at ?? null,
    body: clip(d.body, BODY_LIMIT),
    bodyTruncated: cpLength(d.body) > BODY_LIMIT,
    checks: d.head?.sha ? await checksOf(fetchImpl, token, repo, d.head.sha) : null,
  };
}

async function getIssue(fetchImpl, token, repo, number) {
  const r = await ghGet(fetchImpl, token, `/repos/${repo}/issues/${number}`);
  if (r.status !== 200 || !r.data) throw failed(r.status, `${repo}#${number}`, r.headers);
  const d = r.data;
  return {
    repo,
    number: d.number,
    title: clip(d.title, 200),
    url: ghUrl(d.html_url),
    state: d.state ?? null,
    author: d.user?.login ?? null,
    labels: (Array.isArray(d.labels) ? d.labels : []).slice(0, 6).map((l) => clip(l.name, 60)),
    comments: d.comments ?? 0,
    updatedAt: d.updated_at ?? null,
    body: clip(d.body, BODY_LIMIT),
    bodyTruncated: cpLength(d.body) > BODY_LIMIT,
    isPullRequest: !!d.pull_request,
  };
}

// The search is `involves:{login}`, which matches pull requests and issues the user authored, was assigned to, commented on
// or was mentioned in. GitHub answers at most 1,000 hits (ten pages of 100), newest first. Pages are read until the hits run
// out or the cap is reached. When hits remain unread the answer carries incomplete: true, so zero repos is not proof of no match.
const SEARCH_PAGE = 100;
const SEARCH_PAGES = 10;

// Which repositories of the pull requests and issues the user is involved in carry this number. Zero, one or more: the caller decides.
async function findItemRepo(fetchImpl, token, number, kind) {
  const login = await viewerLogin(fetchImpl, token);
  const extra = kind === 'pr' ? ' is:pr' : kind === 'issue' ? ' is:issue' : '';
  const q = encodeURIComponent(`involves:${login}${extra}`);
  const items = [];
  let total = 0;
  let incomplete = false;
  for (let page = 1; page <= SEARCH_PAGES; page += 1) {
    const r = await ghGet(fetchImpl, token, `/search/issues?q=${q}&sort=updated&per_page=${SEARCH_PAGE}&page=${page}`);
    if (searchStatus(r) !== 200) {
      if (page === 1) throw failed(searchStatus(r), 'Your pull requests and issues', r.headers);
      incomplete = true; // a later page failed: the hits read so far still answer, flagged as partial
      break;
    }
    const batch = Array.isArray(r.data?.items) ? r.data.items : [];
    items.push(...batch);
    total = Number.isInteger(r.data?.total_count) ? r.data.total_count : items.length;
    if (batch.length < SEARCH_PAGE || items.length >= total) break;
  }
  if (items.length < total) incomplete = true;
  const repos = [...new Set(items.filter((n) => n.number === number).map(repoOf).filter(validRepo))];
  return { number, repos, ...(incomplete ? { incomplete: true } : {}) };
}

function repoAndNumber(input) {
  if (!validRepo(input.repo)) throw badInput('repo must be owner/repo');
  const number = numberOf(input.number);
  if (number === null) throw badInput('number must be a whole number, 1 to 9999999');
  return { repo: input.repo, number };
}

// save_change (ADR 0161): how large it may be, what is stored and shown, and the check with the changed lines before the person is asked.
export const MAX_ARGS_BYTES = { save_change: SAVE_ARGS_BYTES };
export const normalizeArgs = (action, args) => (action === 'save_change' ? saveArgs(args) : args);
export const approvalSummary = (action, args) => (action === 'save_change' ? saveSummary(args) : null);
export async function checkWrite({ action, args, token, env, fetch: fetchImpl }) {
  return action === 'save_change' ? codeCheck({ fetch: fetchImpl, token, env }, args) : null;
}

// The gateway calls this. action is the catalog id; anything else is refused. token is the user's access token.
export async function call({ action, args, token, env, app, fetch: fetchImpl }) {
  const input = args && typeof args === 'object' ? args : {};
  if (typeof token !== 'string' || !token) throw Object.assign(new Error('no GitHub sign-in'), { status: 401 });
  if (action === 'list_files' || action === 'read_file' || action === 'save_change') return codeCall(action, { fetch: fetchImpl, token, env, app }, input);
  if (action === 'my_pull_requests') return myPullRequests(fetchImpl, token);
  if (action === 'get_pull_request') {
    const { repo, number } = repoAndNumber(input);
    return getPullRequest(fetchImpl, token, repo, number);
  }
  if (action === 'get_issue') {
    const { repo, number } = repoAndNumber(input);
    return getIssue(fetchImpl, token, repo, number);
  }
  if (action === 'find_item_repo') {
    const number = numberOf(input.number);
    if (number === null) throw badInput('number must be a whole number, 1 to 9999999');
    if (input.kind !== undefined && !['pr', 'issue'].includes(input.kind)) throw badInput('kind must be pr or issue');
    return findItemRepo(fetchImpl, token, number, input.kind);
  }
  if (action === 'git_credential') {
    // returnsSecret: the gateway never exposes this action. It is here for an internal caller (ADR 0102 step 5).
    return { login: await viewerLogin(fetchImpl, token), token, scope: GITHUB_SCOPE };
  }
  throw badInput(`unknown github action: ${action}`);
}
