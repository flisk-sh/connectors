// Release gates for ONE connector: github-app (the Flisk GitHub App that runs the review bot, ADR 0102, kind platform).
// Run from worker/: bun gates/github-app.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. NOT RUN is never green, and the exit code is non-zero when a level FAILED.
//
//  G0 catalog       github-app.json lists get_pr_diff, get_collaborator_permission, post_pr_review, post_pr_comment, and the adapter has a branch for each
//  G1 stub tests    the six github-app unit test files ran (more than zero tests) and pass
//  G2 live upstream the REAL api.github.com answers in the shape the adapter parses (token, unified diff, permission)
//                   NOT RUN without GitHub App credentials and a test installation, pull request and login (see LIVE_NAMES).
//  G3 adapter live  the adapter with the real fetch returns right answers (the diff, the known permission, a non-collaborator is none), 3 bad inputs answer 400
//                   NOT RUN without the same credentials.
//  G4a gateway      the real gateway refuses no, garbage and tampered tokens (401) and an unknown action (404), before any upstream call
//  G4b gateway      writes are internal only: a read token and a write token both get 403, nothing is parked, zero upstream calls
//  G5 canary        a wrong permission answer (plausible, one step off) fails the G3 checks; NOT RUN when G3 did not run live
//  G6 production    connectors.flisk.si refuses a call without a token with 401 (one polite request)
//  G7 prod authed   a signed read-token call to production is refused 403 internal_only (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat       chat answers through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
//
// The four capabilities are all internal (INTERNAL_ONLY in the adapter): the reads are the review bot's, the writes post with Flisk's own
// App key. So no caller, with any token, is answered by the gateway for them. G3 calls the adapter directly with internal: true, the way the
// review pipeline does, and G4a/G4b/G7 prove the gateway refuses them for callers.
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { call, installationToken } from '../src/adapters/github-app.js';
import { harness, appAuth } from '../test/support.js';
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, productionLevel, productionAuthedLevel, inChatLevel, level, live, ok, realFetch, descriptor, report } from './lib.mjs';

const CAPS = ['get_collaborator_permission', 'get_pr_diff', 'post_pr_comment', 'post_pr_review'];
const READ_BODY = { connector: 'github-app', action: 'get_pr_diff', args: { installation: 1, repo: 'flisk-sh/connectors', number: 1 } };

// Live inputs. All seven must be set for G2/G3/G5 to run. They are read from the environment only and never printed or written.
const LIVE_NAMES = ['GITHUB_APP_ID', 'GITHUB_APP_KEY', 'GATE_GITHUB_INSTALLATION', 'GATE_GITHUB_REPO', 'GATE_GITHUB_PR', 'GATE_GITHUB_LOGIN', 'GATE_GITHUB_LOGIN_PERMISSION'];
const missing = LIVE_NAMES.filter((n) => !process.env[n]);
const liveReady = missing.length === 0;
const liveEnv = { GITHUB_APP_ID: process.env.GITHUB_APP_ID, GITHUB_APP_KEY: process.env.GITHUB_APP_KEY };
const installation = Number(process.env.GATE_GITHUB_INSTALLATION);
const repo = process.env.GATE_GITHUB_REPO;
const number = Number(process.env.GATE_GITHUB_PR);
const login = process.env.GATE_GITHUB_LOGIN;
const expectPermission = process.env.GATE_GITHUB_LOGIN_PERMISSION;
const PERMISSIONS = ['admin', 'maintain', 'write', 'triage', 'read', 'none'];
const GH_HEADERS = (token, accept = 'application/vnd.github+json') => ({
  authorization: `Bearer ${token}`,
  accept,
  'x-github-api-version': '2022-11-28',
  'user-agent': 'flisk-connectors',
});
const rateLimit = (res) => {
  if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
};

// G0
await catalogLevel('github-app', CAPS);

// G1: the six unit test files of this connector (paths relative to worker/).
await stubTestsLevel([
  'test/adapters/github-app.test.js',
  'test/adapters/github-app-approval.test.js',
  'test/adapters/github-app-gateway.test.js',
  'test/adapters/github-app-public.test.js',
  'test/adapters/github-app-review.test.js',
  'test/adapters/github-app-status.test.js',
]);

// G2 and G3 (and the G5 canary that reuses G3's answers). The live checks run the real adapter with the real fetch.
// Every answer the live checks get is recorded, so the canary replays them with no network and no extra calls to GitHub.
const replay = new Map();
const keyOf = (a) => JSON.stringify([a.action, a.args]);
const recording = async (a) => {
  try {
    const v = await call(a);
    replay.set(keyOf(a), { v });
    return v;
  } catch (e) {
    replay.set(keyOf(a), { e });
    throw e;
  }
};
const replayed = async (a) => {
  const hit = replay.get(keyOf(a));
  if (!hit) throw new Error(`canary: no recorded answer for ${a.action}`);
  if (hit.e) throw hit.e;
  return hit.v;
};

async function liveChecks(callFn) {
  const diff = await callFn({ action: 'get_pr_diff', args: { installation, repo, number }, env: liveEnv, fetch: realFetch, internal: true });
  ok(typeof diff.diff === 'string' && /^diff --git /m.test(diff.diff), 'the pull request diff has no "diff --git" header');
  ok(/^@@ /m.test(diff.diff), 'the pull request diff has no hunk header');
  ok(typeof diff.truncated === 'boolean', `truncated is ${typeof diff.truncated}, wanted a boolean`);
  ok(diff.diff.length <= 200000, `the diff is ${diff.diff.length} characters, over the 200000 cut`);

  const perm = await callFn({ action: 'get_collaborator_permission', args: { installation, repo, login }, env: liveEnv, fetch: realFetch, internal: true });
  ok(PERMISSIONS.includes(perm.permission), `permission ${perm.permission} is not one of ${PERMISSIONS.join(', ')}`);
  ok(perm.permission === expectPermission, `${login} has ${perm.permission} on ${repo}, the gate expects ${expectPermission}`);

  const nobody = await callFn({ action: 'get_collaborator_permission', args: { installation, repo, login: 'flisk-gate-nobody-0000' }, env: liveEnv, fetch: realFetch, internal: true });
  ok(nobody.permission === 'none', `a login that is not a collaborator answered ${nobody.permission}, wanted none`);

  for (const [action, args] of [
    ['get_pr_diff', { installation, repo: 'nope', number }],
    ['get_pr_diff', { installation, repo, number: 0 }],
    ['get_collaborator_permission', { installation, repo, login: '-bad-' }],
  ]) {
    let status = 0;
    await callFn({ action, args, env: liveEnv, fetch: realFetch, internal: true }).catch((e) => { status = e.status; });
    ok(status === 400, `${action} ${JSON.stringify(args)} answered ${status}, wanted 400`);
  }
}

if (!liveReady) {
  await level('G2', 'live upstream: contract, adapter answers and canary', async () => ({
    notRun: `GitHub App credentials not available: set ${missing.join(', ')} (the App id and PKCS#8 key, and a test installation, a pull request it can read and a login with a known permission; never commit them)`,
  }));
} else {
  await level('G2', 'upstream contract', () => live(async () => {
    const token = await installationToken(liveEnv, installation, realFetch);
    const d = await realFetch(`https://api.github.com/repos/${repo}/pulls/${number}`, { headers: GH_HEADERS(token, 'application/vnd.github.v3.diff'), redirect: 'manual' });
    rateLimit(d);
    ok(d.status === 200, `the pull request diff answered ${d.status}`);
    ok(/^diff --git /m.test(await d.text()), 'the diff answer is not a unified diff');
    const p = await realFetch(`https://api.github.com/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, { headers: GH_HEADERS(token), redirect: 'manual' });
    rateLimit(p);
    ok(p.status === 200 || p.status === 404, `the collaborator permission answered ${p.status}, wanted 200 or 404`);
    if (p.status === 200) ok(typeof (await p.json()).permission === 'string', 'the collaborator permission has no permission string');
    return { note: 'installation token, unified diff and collaborator permission answer in the shape the adapter parses' };
  }));

  await level('G3', 'adapter against the live upstream', () => live(async () => {
    await liveChecks(recording);
    return { note: 'diff header and hunk, known permission, non-collaborator none, 3 bad inputs answered 400' };
  }));
}

// G4a: no, garbage and tampered tokens are 401 and an unknown action is 404, with zero upstream calls.
await gatewayAuthLevel(READ_BODY);

// G4b: writes are internal only. The example args are valid for the adapter, and no call may reach GitHub.
// The gateway answers 403 for both token kinds (a read token fails the write scope first, a write token hits internal_only).
await level('G4b', 'writes are internal only: refused for every token, zero upstream calls', async () => {
  const examples = {
    post_pr_review: { installation: 1, repo: 'flisk-sh/connectors', number: 1, event: 'COMMENT', body: 'gate example, not sent' },
    post_pr_comment: { installation: 1, repo: 'flisk-sh/connectors', number: 1, body: 'gate example, not sent' },
  };
  const writes = descriptor('github-app').capabilities.filter((c) => c.access === 'write');
  ok(writes.length > 0, 'the catalog has no write capability to check');
  const seen = [];
  for (const cap of writes) {
    if (!examples[cap.id]) throw new Error(`the gate has no example args for ${cap.id}`);
    let upstream = 0;
    const h = harness({ catalog: createCatalog(CATALOG), fetch: async () => { upstream += 1; return new Response('{}', { status: 200 }); } });
    const body = { connector: 'github-app', action: cap.id, args: examples[cap.id] };
    const ip = { 'cf-connecting-ip': '198.51.100.44' };
    const ro = await h.post('/api/call', body, { auth: await appAuth(['read']), headers: ip });
    ok(ro.status === 403, `${cap.id} with a read-only token answered ${ro.status}, wanted 403`);
    const rw = await h.post('/api/call', body, { auth: await appAuth(['read', 'write']), headers: ip });
    ok(rw.status === 403, `${cap.id} with a write token answered ${rw.status}, wanted 403`);
    const err = (await rw.json().catch(() => ({}))).error;
    ok(err === 'internal_only', `${cap.id} with a write token was refused as ${err}, wanted internal_only`);
    ok(h.db.raw.query('SELECT id FROM pending').all().length === 0, `${cap.id} parked a pending row`);
    ok(upstream === 0, `${cap.id} reached GitHub ${upstream} times`);
    seen.push(`${cap.id} ${ro.status}/${rw.status}`);
  }
  return { note: `${seen.join(', ')}; nothing parked; zero upstream calls` };
});

// G5: a canary. The wrong answer is one step off (a permission that is plausible but not the real one). The G3 checks must reject it.
if (!liveReady) {
  await level('G5', 'canary: a wrong permission fails the live checks', async () => ({
    notRun: 'G3 did not run live (GitHub App credentials are not available), so there is no live answer to break',
  }));
} else {
  await level('G5', 'canary: a wrong permission fails the live checks', async () => {
    if (replay.size === 0) return { notRun: 'G3 recorded no answers (it did not run or stopped at its first call)' };
    const wrong = async (a) => {
      const r = await replayed(a);
      if (a.action === 'get_collaborator_permission') return { permission: r.permission === 'none' ? 'read' : 'none' };
      return r;
    };
    let why = null;
    await liveChecks(wrong).then(() => { why = null; }, (e) => { why = String(e.message); });
    ok(why !== null, 'a wrong permission answer was NOT caught: the live checks are too weak');
    if (/canary: no recorded/.test(why)) return { notRun: `G3 stopped before every answer was recorded (${why})` };
    return { note: `caught: ${why.slice(0, 120)}` };
  });
}

// G6: production refuses a call without a token.
await productionLevel(READ_BODY);

// G7: a signed read token is refused for an internal read. The proof is the refusal, not an answer.
await productionAuthedLevel(READ_BODY, (status, text) => {
  ok(status === 403 && /internal_only/.test(text), `production answered ${status} to an internal read with a read token, wanted 403 internal_only`);
}, 'github-app reads are internal only, so a signed call is expected to be refused (403 internal_only), not answered');

// G8
await inChatLevel();

report('github-app');
