// Release gates for ONE connector: citable (citable.flisk.si, ADR 0111). Run from worker/: bun gates/citable.gate.mjs
// Same shape as the weather and maps gates: PASS, FAIL or NOT RUN per level, NOT RUN is never green, exit 1 when any level FAILED.
// citable has no adapter: the gateway's generic GET transport calls https://citable.flisk.si/api/check?url=... (keyless, read only).
// It makes about six live calls to citable.flisk.si on purpose: more trips the zone's rate limit (Cloudflare 429).
//
//  G0 catalog        citable.json lists exactly one capability, check
//  G1 stub tests     the citable transport tests ran (more than zero) and pass
//  G2 contract       the REAL citable.flisk.si answer still has the shape the gateway wraps (url, host, score, grade, checks)
//  G3 gateway live   the real gateway, real fetch: example.com answers right (score is the sum of the check points, the HTTPS
//                    200 page passes "indexable", a 404 page does not), every call goes to citable.flisk.si, 4 bad inputs answer 400
//  G4a gateway       the real gateway refuses a call with no token, a garbage token and a tampered token (401), and an unknown action (404)
//  G4b approval      no write or spend action: NOT RUN by itself
//  G5 canary         a plausible-but-wrong answer (score 88 over checks that add up to 15) fails G3; NOT RUN when G3 did not run live
//  G6 production     connectors.flisk.si refuses a citable call without a token with 401
//  G7 prod authed    a signed app call to production returns the example.com check (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat        chat answers a citable question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { createLimiter } from '../src/rate-limit.js';
import { appAuth, harness, NOW } from '../test/support.js';
import {
  approvalLevel,
  catalogLevel,
  gatewayAuthLevel,
  inChatLevel,
  level,
  live,
  ok,
  productionLevel,
  realFetch,
  report,
  stubTestsLevel,
} from './lib.mjs';

const ORIGIN = 'https://citable.flisk.si/api/check?url=';
const GRADES = ['A', 'B', 'C', 'D', 'E', 'F'];
const STATUSES = ['pass', 'warn', 'fail', 'info'];
const EXAMPLE = 'https://example.com';
const MISSING = 'https://example.com/citable-gate-no-such-page';
const IP = { 'cf-connecting-ip': '198.51.100.60' };
const rateLimited = (r) => {
  if (r.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
};

// What any honest answer must satisfy: the score is the sum of the check points (so a wrong score is caught), the checks add up to a
// 0 to 100 scale, and the answer is about the page that was asked for.
function checkAnswer(d, url) {
  ok(d && typeof d === 'object', 'the answer data is not an object');
  ok(Number.isInteger(d.score) && d.score >= 0 && d.score <= 100, `score ${d.score} is not a whole number from 0 to 100`);
  ok(GRADES.includes(d.grade), `grade ${d.grade} is not A to F`);
  ok(Array.isArray(d.checks) && d.checks.length > 0, 'the answer has no checks');
  for (const c of d.checks) {
    ok(typeof c.title === 'string' && c.title.length > 0, `check ${c.id} has no title`);
    ok(STATUSES.includes(c.status), `check ${c.id} has status ${c.status}`);
    ok(Number.isInteger(c.points) && Number.isInteger(c.max) && c.points >= 0 && c.points <= c.max, `check ${c.id} has ${c.points} points of ${c.max}`);
  }
  const points = d.checks.reduce((a, c) => a + c.points, 0);
  ok(points === d.score, `score ${d.score} is not the sum of the check points (${points}): a wrong score`);
  const max = d.checks.reduce((a, c) => a + c.max, 0);
  ok(max === 100, `the checks add up to ${max} possible points, wanted 100`);
  ok(d.host === new URL(url).host, `the answer is about ${d.host}, not ${new URL(url).host}`);
}

// The gateway's own path (harness + real transport). `upstream` stands in for fetch: realFetch live, a fake for the canary.
async function gatewayChecks(upstream) {
  const urls = [];
  const h = harness({
    catalog: createCatalog(CATALOG),
    rateLimiter: createLimiter({ now: () => NOW * 1000 }),
    fetch: async (u, init) => {
      urls.push(String(u));
      return upstream(String(u), init);
    },
  });
  const auth = await appAuth(['read']);
  const call = (args) => h.post('/api/call', { connector: 'citable', action: 'check', args }, { auth, headers: IP });

  const res = await call({ url: EXAMPLE });
  rateLimited(res);
  ok(res.status === 200, `example.com check answered ${res.status}, wanted 200`);
  const body = await res.json();
  ok(body.result && body.result.untrusted === true && body.result.source === 'citable', 'the answer is not wrapped as untrusted citable data');
  const d = body.result.data;
  checkAnswer(d, EXAMPLE);
  const indexable = d.checks.find((c) => c.id === 'indexable');
  ok(indexable && indexable.status === 'pass', `example.com "indexable" is ${indexable && indexable.status}: a 200 HTTPS page must pass`);

  const missing = await call({ url: MISSING });
  rateLimited(missing);
  ok(missing.status === 200, `a 404 page check answered ${missing.status}, wanted 200 with a report`);
  const m = (await missing.json()).result.data;
  checkAnswer(m, MISSING);
  const idx404 = m.checks.find((c) => c.id === 'indexable');
  ok(idx404 && idx404.status !== 'pass', `a 404 page passed "indexable" (${idx404 && idx404.status}): a missing page cannot be quoted`);

  for (const args of [{}, { url: '' }, { url: 'ftp://example.com' }, { url: 'http://' }]) {
    const r = await call(args);
    rateLimited(r);
    ok(r.status === 400, `${JSON.stringify(args)} answered ${r.status}, wanted 400`);
  }
  const stray = urls.find((u) => !u.startsWith(ORIGIN));
  ok(!stray, `a call left the citable origin: ${stray}`);
  return { note: `example.com score ${d.score} grade ${d.grade}, a 404 page, 4 bad inputs answered 400; ${urls.length} upstream calls` };
}

let g3Live = false;

// ---- G0
await catalogLevel('citable', ['check']);

// ---- G1: the two test files that cover the citable transport (the generic GET and its service binding)
await stubTestsLevel(['test/transport-studio.test.js', 'test/service-binding-http.test.js']);

// ---- G2: the real upstream still answers in the shape the gateway wraps
await level('G2', 'upstream contract', () =>
  live(async () => {
    const res = await realFetch(`${ORIGIN}${encodeURIComponent(EXAMPLE)}`, { headers: { accept: 'application/json' }, redirect: 'manual' });
    if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
    ok(res.ok, `citable answered ${res.status}`);
    const j = await res.json();
    ok(typeof j.url === 'string' && typeof j.finalUrl === 'string' && typeof j.host === 'string', 'the answer has no url, finalUrl or host');
    ok(Number.isInteger(j.score) && typeof j.grade === 'string', 'the answer has no integer score or grade');
    ok(
      Array.isArray(j.checks) &&
        j.checks.every(
          (c) =>
            typeof c.id === 'string' &&
            typeof c.title === 'string' &&
            typeof c.status === 'string' &&
            typeof c.summary === 'string' &&
            Number.isInteger(c.points) &&
            Number.isInteger(c.max),
        ),
      'a check lacks id, title, status, summary, points or max',
    );
    return { note: 'url, finalUrl, host, score, grade and checks[] with id, title, status, summary, points, max' };
  }),
);

// ---- G3: the real gateway with the real fetch
await level('G3', 'gateway against the live upstream', () =>
  live(async () => {
    const out = await gatewayChecks(realFetch);
    g3Live = true;
    return out;
  }),
);

// ---- G4a, G4b
await gatewayAuthLevel({ connector: 'citable', action: 'check', args: { url: EXAMPLE } });
await approvalLevel('citable', {});

// ---- G5 canary: a plausible-but-wrong answer must fail the same gateway checks
await level('G5', 'canary: a plausible-but-wrong answer fails the gates', async () => {
  if (!g3Live) return { notRun: 'G3 did not run against the live upstream, so there is no live check to canary' };
  const wrong = (u) => {
    const host = new URL(u).host;
    return new Response(
      JSON.stringify({
        url: u,
        finalUrl: u,
        host,
        checkedAt: '2026-12-03T00:00:00.000Z',
        score: 88,
        grade: 'B',
        checks: [
          { id: 'indexable', title: 'The page can be indexed and quoted', status: 'pass', points: 15, max: 15, summary: 'ok', details: [] },
          { id: 'content', title: 'Readable without JavaScript', status: 'fail', points: 0, max: 85, summary: 'no text', details: [] },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  let caught = '';
  await gatewayChecks(async (u) => wrong(u)).then(
    () => {},
    (e) => {
      caught = String(e && e.message ? e.message : e);
    },
  );
  ok(caught, 'a score of 88 over checks that add up to 15 was NOT caught: the gates cannot fail');
  ok(/sum of the check points/.test(caught), `the canary failed for another reason: ${caught}`);
  return { note: `caught: ${caught}` };
});

// ---- G6
await productionLevel({ connector: 'citable', action: 'check', args: { url: EXAMPLE } });

// ---- G7: a signed app call to production (the same check as gates/weather.gate.mjs, with the live-level 429 handling)
await level('G7', 'production with a signed app token', () => {
  const token = process.env.GATE_APP_TOKEN;
  if (!token) return { notRun: 'set GATE_APP_TOKEN to a fresh read-scope fa1 app token (never commit it); this is the level that proves the CITABLE binding' };
  return live(async () => {
    const res = await fetch('https://connectors.flisk.si/api/call', {
      method: 'POST',
      headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json', authorization: `App ${token}` },
      body: JSON.stringify({ connector: 'citable', action: 'check', args: { url: EXAMPLE } }),
    });
    if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
    ok(res.status === 200, `production answered ${res.status}`);
    const j = JSON.parse(await res.text());
    ok(j.result && j.result.source === 'citable' && j.result.data && j.result.data.host === 'example.com', 'production answer is not the example.com check');
    checkAnswer(j.result.data, EXAMPLE);
    return { note: `200 with the example.com check, score ${j.result.data.score}` };
  });
});

// ---- G8
await inChatLevel();

report('citable');
