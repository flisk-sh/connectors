// The GitHub App that runs the review bot (kind platform, ADR 0102). Ported from chat's src/github-app.js and src/review.js:
// the webhook signature check, the App JWT, the installation token, the review-bot reads (the diff, a collaborator's
// permission), the two write actions (a pull request review and a comment), and the webhook intake (handle_webhook).
// The webhook route is worker/src/webhooks.js: it verifies the signature, then calls handle_webhook here.
// The review model call and the Fleet run are not here yet (ADR 0102, open items).
// The two write actions (post_pr_review, post_pr_comment) are internal only: the gateway refuses them (403) and never parks
// them. Only the review pipeline calls them, and that pipeline is not built yet (ADR 0102, open items).
// handle_webhook is not a catalog action: only the webhook route calls it. The App id and private key come only from
// platformEnv (GITHUB_APP_ID, GITHUB_APP_KEY). Nothing is returned that is a secret.

const API = 'https://api.github.com';
import { getAutoRepo, setAutoRepo } from '../auto-repos.js';

const enc = new TextEncoder();
const EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'];
const BODY_MAX = 65536;
const DIFF_MAX = 200_000;
const WRITE = new Set(['write', 'maintain', 'admin']);
// "auto on|off" is for people who can manage the repo, not every writer.
const MANAGE = new Set(['maintain', 'admin']);
// The comment that asks for a review (chat's TRIGGER, unchanged): "@flisk-chat review", "review run", "auto on|off".
// It is matched by reviewCommand below, not by one regex: the old TRIGGER had a lazy gap, which rescans the line for every
// mention, so a long line of "@chat " ran in quadratic time on each delivery.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const b64url = (u) => btoa(String.fromCharCode(...new Uint8Array(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hexOf = (u) => [...new Uint8Array(u)].map((b) => b.toString(16).padStart(2, '0')).join('');
const badInput = (message) => Object.assign(new Error(message), { status: 400 });

// The webhook check: GitHub signs the raw body with the webhook secret ("sha256=<hex>"). Constant time compare.
export async function verifySignature(secret, body, header) {
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(header || '')) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hexOf(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  const got = header.slice(7);
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (got.charCodeAt(i) || 0);
  return diff === 0;
}

// The App's private key must be PKCS#8 PEM (openssl pkcs8 -topk8 -nocrypt -in app.pem); GitHub hands out PKCS#1.
async function appJwt(env, now = Date.now()) {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_KEY) throw new Error('the GitHub App is not configured');
  const der = Uint8Array.from(atob(String(env.GITHUB_APP_KEY).replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(now / 1000) - 30;
  const head = b64url(enc.encode('{"alg":"RS256","typ":"JWT"}'));
  const body = b64url(enc.encode(JSON.stringify({ iat, exp: iat + 540, iss: env.GITHUB_APP_ID })));
  return `${head}.${body}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${body}`)))}`;
}

// The installation token for one installation. Never returned to a caller: the adapter uses it for one request.
export async function installationToken(env, installation, fetchImpl, now = Date.now()) {
  const res = await fetchImpl(`${API}/app/installations/${installation}/access_tokens`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await appJwt(env, now)}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flisk-connectors',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the App installation`);
  const token = (await res.json().catch(() => null))?.token;
  if (typeof token !== 'string' || !token) throw new Error('GitHub gave no installation token');
  return token;
}

async function ghPost(fetchImpl, token, path, body) {
  const res = await fetchImpl(`${API}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flisk-connectors',
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split('/').slice(-2).join('/')}`);
  return res.json().catch(() => ({}));
}

// A GET for the review bot. Returns the Response; the caller decides what a 404 means.
async function ghGet(fetchImpl, token, path, accept = 'application/vnd.github+json') {
  return fetchImpl(`${API}${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flisk-connectors',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
}

export const validRepo = (r) => typeof r === 'string' && /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(r) && r.split('/').every((x) => !/^\.+$/.test(x));
// One bound for both the number form and the string form (at most 9 digits), so a value that passes as a JSON number
// passes as a string too and the stored args always hold the integer that runs.
const NUMBER_MAX = 999999999;
const numberField = (v, what) => {
  const n = typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : v;
  if (!Number.isInteger(n) || n < 1 || n > NUMBER_MAX) throw badInput(`${what} must be a whole number, 1 to ${NUMBER_MAX}`);
  return n;
};

// The repo and installation that every review-bot read needs.
function repoTarget(input) {
  if (!validRepo(input.repo)) throw badInput('repo must be owner/repo');
  const installation = numberField(input.installation, 'installation');
  return { repo: input.repo, installation };
}

// The shared fields of the pull request actions (reads and writes) and their checks.
function pullTarget(input) {
  const { repo, installation } = repoTarget(input);
  return { repo, installation, number: numberField(input.number, 'number') };
}

// The write actions also carry a body.
function target(input) {
  const t = pullTarget(input);
  if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > BODY_MAX) throw badInput(`body must be 1 to ${BODY_MAX} UTF-16 code units`);
  return { ...t, body: input.body };
}

// The gateway calls this for an approved write or a catalog read. token is null for kind platform, and env holds only
// platformEnv names. The webhook route calls it with action handle_webhook and db (the D1 binding, env.DB); db is given
// only on that path, never through platformEnv.
// The review-bot reads (get_pr_diff, get_collaborator_permission) read any repo the App is installed on, for any caller
// that names the installation. So they run only on an internal path (internal: true, set by the review pipeline in the
// worker, never by the gateway). The gateway passes the caller's args and nothing else, so a caller cannot set it.
const REVIEW_READS = new Set(['get_pr_diff', 'get_collaborator_permission']);
// The two writes also post with the App's own key, for any installation and repo the caller names. Approval by the requester is
// no check on that, so they are internal too: the gateway refuses them before parking (INTERNAL_ONLY is read by gateway.js).
export const INTERNAL_ONLY = new Set([...REVIEW_READS, 'post_pr_review', 'post_pr_comment']);

// The checks of the two write actions, shared by the call path and approvalSummary so a bad request is refused 400 before
// anything is parked for approval (ADR 0110).
function reviewArgs(input) {
  const t = target(input);
  if (!EVENTS.includes(input.event)) throw badInput(`event must be one of ${EVENTS.join(', ')}`);
  return { ...t, event: input.event };
}

// The args the gateway stores on a pending write: the installation and number as the integers that will run, so the
// stored args, the approval line and the args hash all match the call. Bad args throw 400, as approvalSummary does.
// Other actions return the args unchanged.
export function normalizeArgs(action, args) {
  const input = args && typeof args === 'object' ? args : {};
  if (action === 'post_pr_review') {
    const t = reviewArgs(input);
    return { ...input, installation: t.installation, repo: t.repo, number: t.number, event: t.event, body: t.body };
  }
  if (action === 'post_pr_comment') {
    const t = target(input);
    return { ...input, installation: t.installation, repo: t.repo, number: t.number, body: t.body };
  }
  return input;
}

// The approval line the gateway stores on a pending write (ADR 0110). Pure: no fetch. Bad args throw 400 (status) so
// the gateway answers 400 and never parks them. Other actions return null (the catalog's summary is used).
export function approvalSummary(action, args) {
  const input = args && typeof args === 'object' ? args : {};
  if (action === 'post_pr_review') {
    const t = reviewArgs(input);
    return `Post a ${t.event} review on ${t.repo} pull request #${t.number} as the Flisk GitHub App (${t.body.length} UTF-16 code units of body).`;
  }
  if (action === 'post_pr_comment') {
    const t = target(input);
    return `Post a comment on ${t.repo} pull request #${t.number} as the Flisk GitHub App (${t.body.length} UTF-16 code units).`;
  }
  return null;
}

export async function call({ action, args, env, fetch: fetchImpl, db, internal = false }) {
  const input = args && typeof args === 'object' ? args : {};
  if (REVIEW_READS.has(action) && internal !== true) {
    throw Object.assign(new Error(`${action} is not wired for callers: the review-bot reads run only on the internal review path`), { status: 501 });
  }
  if (action === 'post_pr_review') {
    const t = reviewArgs(input);
    const token = await installationToken(env, t.installation, fetchImpl);
    const d = await ghPost(fetchImpl, token, `/repos/${t.repo}/pulls/${t.number}/reviews`, { event: input.event, body: t.body });
    return { id: d.id ?? null, url: typeof d.html_url === 'string' ? d.html_url : null, event: input.event };
  }
  if (action === 'post_pr_comment') {
    const t = target(input);
    const token = await installationToken(env, t.installation, fetchImpl);
    const d = await ghPost(fetchImpl, token, `/repos/${t.repo}/issues/${t.number}/comments`, { body: t.body });
    return { id: d.id ?? null, url: typeof d.html_url === 'string' ? d.html_url : null };
  }
  if (action === 'get_pr_diff') {
    const t = pullTarget(input);
    const token = await installationToken(env, t.installation, fetchImpl);
    const res = await ghGet(fetchImpl, token, `/repos/${t.repo}/pulls/${t.number}`, 'application/vnd.github.v3.diff');
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for the pull request diff`);
    const text = await res.text();
    // Count code points (characters), not UTF-16 code units, so the cut never splits a surrogate pair.
    const chars = Array.from(text);
    return { diff: chars.slice(0, DIFF_MAX).join(''), truncated: chars.length > DIFF_MAX };
  }
  if (action === 'get_collaborator_permission') {
    const t = repoTarget(input);
    if (typeof input.login !== 'string' || !LOGIN.test(input.login)) throw badInput('login must be a GitHub login');
    const token = await installationToken(env, t.installation, fetchImpl);
    const res = await ghGet(fetchImpl, token, `/repos/${t.repo}/collaborators/${encodeURIComponent(input.login)}/permission`);
    // GitHub answers 404 for someone who is not a collaborator: that is "none", not an error.
    if (res.status === 404) return { permission: 'none' };
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for the collaborator permission`);
    const d = await res.json().catch(() => ({}));
    return { permission: typeof d.permission === 'string' ? d.permission : 'none' };
  }
  if (action === 'handle_webhook') return handleWebhook({ event: input.event, payload: input.payload, env, fetchImpl, db });
  throw badInput(`unknown github-app action: ${action}`);
}

// The review command in a comment body, or null. The same answer as the old TRIGGER regex, in linear time: the command is
// the keyword that follows the first mention (@chat, @flisk-chat) on the same line, where the mention is at the start of
// the text or after whitespace or "(". A line with no keyword after its first mention is skipped whole, and the keyword
// search is reused between mentions, so a long line of mentions costs one pass.
export function reviewCommand(text) {
  const mention = /(?:^|[\s(])@(?:flisk-chat|chat)\b/gi;
  const keyword = /\b(review(?:\s+run)?|auto\s+(?:on|off))\b/gi;
  // The first keyword at or after `from`. Queries come in non-decreasing order, so the last hit answers every query
  // that starts at or before it, and no text is searched twice.
  let knownFrom = -1;
  let knownHit = null;
  const keywordFrom = (from) => {
    if (knownFrom < 0 || from < knownFrom || (knownHit && from > knownHit.index)) {
      keyword.lastIndex = from;
      knownHit = keyword.exec(text);
      knownFrom = from;
    }
    return knownHit;
  };
  let m;
  while ((m = mention.exec(text))) {
    const end = m.index + m[0].length;
    const nl = text.indexOf('\n', end);
    const limit = nl < 0 ? text.length : nl;
    const hit = keywordFrom(end);
    if (hit && hit.index < limit) return hit[1];
    // No keyword follows this mention on its line, so none follows a later mention on that line either.
    mention.lastIndex = limit;
  }
  return null;
}

// The webhook intake (ADR 0102). The route has checked the signature already. Decides whether a delivery asks for a review,
// turns automatic reviews on or off for a repo, or notes that a pull request would be auto-reviewed.
// Returns {ignored: reason}; {accepted: command, repo, number, installation, sender, private, run} for a review command;
// {auto: 'on'|'off', repo, sender} once the auto_repos row is written; or {queued: false, reason, repo} for a pull request
// in a repo where auto is on. It never posts a review: automatic posting waits for the ruling in ADR 0102.
// db is the D1 binding (env.DB). Without it, auto commands and pull requests are ignored.
export async function handleWebhook({ event, payload, env, fetchImpl, db }) {
  if (event === 'pull_request') return pullRequestEvent(payload, db);
  if (event !== 'issue_comment') return { ignored: 'event not handled' };
  const c = payload && typeof payload === 'object' ? payload : {};
  if (c.action !== 'created') return { ignored: 'not a new comment' };
  if (!c.issue || !c.issue.pull_request) return { ignored: 'not a pull request' };
  if (c.issue.state !== 'open') return { ignored: 'pull request is closed' };
  if (!c.comment || c.comment.user?.type === 'Bot') return { ignored: 'bot comment' };
  const found = reviewCommand(String(c.comment.body || ''));
  const command = found ? found.toLowerCase().replace(/\s+/, ' ') : '';
  if (!command) return { ignored: 'no review command' };
  const auto = command.startsWith('auto');
  if (auto && !db) return { ignored: 'auto_repos store is not bound' };
  const installation = c.installation?.id;
  const repo = c.repository?.full_name;
  const sender = c.comment.user?.login;
  if (!Number.isInteger(installation) || installation < 1) return { ignored: 'no App installation' };
  if (!validRepo(repo) || typeof sender !== 'string' || !LOGIN.test(sender)) return { ignored: 'no repository or sender' };
  const number = numberField(c.issue.number, 'number');
  const token = await installationToken(env, installation, fetchImpl);
  const res = await ghGet(fetchImpl, token, `/repos/${repo}/collaborators/${encodeURIComponent(sender)}/permission`);
  const perm = res.ok ? (await res.json().catch(() => ({}))).permission : 'none';
  if (auto) {
    if (!MANAGE.has(perm)) return { ignored: 'auto needs admin or maintain' };
    const on = command === 'auto on';
    const id = c.comment.user.id;
    await setAutoRepo(db, { repo, login: sender, githubId: Number.isSafeInteger(id) && id > 0 ? id : null, on });
    return { auto: on ? 'on' : 'off', repo, sender };
  }
  if (!WRITE.has(perm)) return { ignored: 'no write access' };
  return { accepted: command, repo, number, installation, sender, private: !!c.repository.private, run: command === 'review run' };
}

// A pull request event. Only opened, reopened, synchronize and ready_for_review matter. Where auto is on, the review is not
// queued: posting it automatically waits for the ruling in ADR 0102.
async function pullRequestEvent(payload, db) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (!['opened', 'reopened', 'synchronize', 'ready_for_review'].includes(p.action)) return { ignored: 'event not handled' };
  const repo = p.repository?.full_name;
  if (!validRepo(repo)) return { ignored: 'no repository' };
  if (!db) return { ignored: 'auto_repos store is not bound' };
  if (!(await getAutoRepo(db, repo))) return { ignored: 'auto is off for this repo' };
  return { queued: false, reason: 'auto posting waits for the ruling in ADR 0102', repo };
}
