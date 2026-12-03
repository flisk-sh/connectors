// Release gates for ONE connector: ranker (ranker.flisk.si, keyless, read only, a Cloudflare Worker that ranks GitHub products by
// stars gained). Run from worker/: bun gates/ranker.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. NOT RUN is never green; the exit code is non-zero when any level FAILED.
// There is no ranker adapter: the gateway's generic GET transport (kind none) runs the three catalog URLs, so the live levels go
// through the real gateway code with the real fetch.
//
//  G0 catalog        ranker.json lists exactly trending, list_products and search_products, all read
//  G1 stub tests     the gateway tests that cover ranker (transport + service binding) ran and pass
//  G2 contract       the REAL ranker.flisk.si answers still have the shape the gateway and the checks below read
//  G3 gateway live   the gateway with the real fetch answers right: rank order, period, gain <= stars, repo and slug agree, the
//                    search rows are listed products, and 4 bad inputs answer 400 with zero upstream calls
//  G4a gateway       the real gateway refuses no, garbage and tampered tokens (401) and an unknown action (404) with zero upstream calls
//  G4b approval      not applicable: ranker has no write or spend capability (NOT RUN by design)
//  G5 canary         a trending list with its gains reversed (plausible, wrong) fails G3's checks
//  G6 production     connectors.flisk.si refuses a ranker call without a token with 401 (one polite request)
//  G7 prod authed    a signed app call to production returns a trending list (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat        chat answers a ranker question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
//
// About 8 live requests per run (3 in G2, 4 in G3, 1 in G6). A 429 from the zone is NOT RUN, never a pass or a fail.
import { harness, appAuth } from '../test/support.js';
import {
  level,
  ok,
  live,
  realFetch,
  catalog,
  catalogLevel,
  stubTestsLevel,
  gatewayAuthLevel,
  approvalLevel,
  productionLevel,
  productionAuthedLevel,
  inChatLevel,
  report,
} from './lib.mjs';

const CONNECTOR = 'ranker';
const IDS = ['list_products', 'search_products', 'trending'];
const REPO = /^[^/\s]+\/[^/\s]+$/;
// A slug is an identifier, not the owner: it can lag a repo rename (react/react is slugged facebook-react), so only its form is checked.
const lowerSlug = (s) => typeof s === 'string' && s.length > 0 && s === s.toLowerCase() && !/\s/.test(s);
const BODY = { connector: CONNECTOR, action: 'trending', args: { period: 'daily' } };

const rateLimited = () => Object.assign(new Error('HTTP 429'), { status: 429 });
const keyOf = (action, args) => `${action} ${JSON.stringify(args)}`;

// The shape checks. Each takes the answer's data (the gateway's result.data) and throws on a wrong answer.
function checkRepos(list) {
  ok(Array.isArray(list) && list.length >= 600 && list.length <= 1500, `list_products has ${list && list.length} products, wanted 600 to 1500 (about 880 are listed)`);
  const slugs = new Set();
  for (const p of list) {
    ok(typeof p.slug === 'string' && p.slug.length > 0, 'a listed product has no slug');
    ok(typeof p.repo === 'string' && REPO.test(p.repo), `repo ${p.repo} is not owner/name`);
    ok(lowerSlug(p.slug), `slug ${p.slug} is not one lowercase word`);
    slugs.add(p.slug);
  }
  ok(slugs.size === list.length, `${list.length - slugs.size} duplicate slugs in list_products`);
  ok(list.some((p) => p.repo === 'flisk-sh/ranker' && p.slug === 'flisk-sh-ranker'), 'list_products does not list the ranker own repo flisk-sh/ranker');
}

function checkTrending(list, period) {
  ok(Array.isArray(list) && list.length >= 5, `trending ${period} has ${list && list.length} items, wanted at least 5`);
  list.forEach((p, i) => {
    ok(p.rank === i + 1, `trending ${period}: rank ${p.rank} sits at position ${i + 1}`);
    ok(p.period === period, `trending ${period}: rank ${p.rank} says period ${p.period}`);
    ok(Number.isInteger(p.stars) && p.stars >= 0, `trending ${period}: rank ${p.rank} has stars ${p.stars}`);
    ok(Number.isInteger(p.gain) && p.gain >= 0 && p.gain <= p.stars, `trending ${period}: rank ${p.rank} gain ${p.gain} is not between 0 and its ${p.stars} stars`);
    ok(typeof p.verified === 'boolean', `trending ${period}: rank ${p.rank} verified is ${typeof p.verified}`);
    ok(typeof p.repo === 'string' && REPO.test(p.repo), `trending ${period}: rank ${p.rank} repo ${p.repo} is not owner/name`);
    ok(lowerSlug(p.slug), `trending ${period}: slug ${p.slug} is not one lowercase word`);
    if (i > 0) ok(p.gain <= list[i - 1].gain, `trending ${period}: gain rises at rank ${p.rank} (${p.gain} after ${list[i - 1].gain})`);
  });
}

function checkSearch(res, q, listed) {
  ok(res && Number.isInteger(res.n) && Number.isInteger(res.total) && typeof res.html === 'string', 'search answer lacks n, total or html');
  ok(res.total >= 500 && res.total <= 1500, `search total is ${res.total}, wanted 500 to 1500 (about 880 are listed)`);
  ok(res.n >= 0 && res.n <= res.total, `search n ${res.n} is outside 0 to total ${res.total}`);
  const rows = res.html.match(/data-r="[^"]+"/g) || [];
  ok(rows.length === res.n, `search html has ${rows.length} result rows, n says ${res.n}`);
  for (const row of rows) {
    const repo = row.slice('data-r="'.length, -1).toLowerCase();
    ok(listed.has(repo), `search returned ${repo}, which list_products does not list`);
  }
  ok(res.n === 0 || new RegExp(q, 'i').test(res.html), `a search result does not mention ${q}`);
}

// Runs every shape check against an answer source: answer(action, args) returns the result data.
async function checkAnswers(answer) {
  const repos = await answer('list_products', {});
  checkRepos(repos);
  const listed = new Set(repos.map((p) => p.repo.toLowerCase()));
  checkTrending(await answer('trending', { period: 'daily' }), 'daily');
  checkTrending(await answer('trending', { period: 'weekly' }), 'weekly');
  checkSearch(await answer('search_products', { q: 'invoice' }), 'invoice', listed);
}

// G3 fills this with the live answers, so the G5 canary can alter one real answer without another request.
const cache = new Map();
let g3Done = false;

// ---- G0
await catalogLevel(CONNECTOR, IDS);

// ---- G1
await stubTestsLevel(['test/transport.test.js', 'test/service-binding-http.test.js']);

// ---- G2
await level('G2', 'upstream contract', () => live(async () => {
  const get = async (url) => {
    const r = await realFetch(url, { headers: { accept: 'application/json' } });
    if (r.status === 429) throw rateLimited();
    ok(r.ok, `${url} answered ${r.status}`);
    return r.json();
  };
  const repos = await get('https://ranker.flisk.si/api/repos');
  ok(Array.isArray(repos) && repos.length > 0, '/api/repos is not a non-empty list');
  ok(typeof repos[0].slug === 'string' && typeof repos[0].repo === 'string', '/api/repos items have no slug or repo');
  const trending = await get('https://ranker.flisk.si/api/trending?period=daily');
  ok(Array.isArray(trending) && trending.length > 0, '/api/trending is not a non-empty list');
  for (const k of ['rank', 'slug', 'name', 'repo', 'stars', 'gain', 'verified', 'period']) ok(trending[0][k] !== undefined, `/api/trending item has no ${k}`);
  ok(Number.isInteger(trending[0].rank) && Number.isInteger(trending[0].stars) && Number.isInteger(trending[0].gain), '/api/trending rank, stars or gain is not an integer');
  const search = await get('https://ranker.flisk.si/api/search?q=invoice&period=daily');
  ok(Number.isInteger(search.n) && Number.isInteger(search.total) && typeof search.html === 'string', '/api/search has no n, total or html');
  return { note: '/api/repos, /api/trending and /api/search have the shapes the gateway reads' };
}));

// ---- G3
await level('G3', 'gateway against the live upstream', () => live(async () => {
  const auth = await appAuth(['read']);
  const upstream = [];
  const h = harness({
    catalog: catalog(),
    fetch: (url, init) => {
      upstream.push(String(url));
      return realFetch(url, init);
    },
  });
  const ip = { 'cf-connecting-ip': '198.51.100.31' };
  const send = (action, args) => h.post('/api/call', { connector: CONNECTOR, action, args }, { auth, headers: ip });

  const answer = async (action, args) => {
    const key = keyOf(action, args);
    if (!cache.has(key)) {
      const res = await send(action, args);
      if (res.status === 429) throw rateLimited();
      ok(res.status === 200, `${key} answered ${res.status}, wanted 200`);
      const body = await res.json();
      ok(body.result && body.result.untrusted === true && body.result.source === CONNECTOR, `${key} answer is not marked untrusted from ${CONNECTOR}`);
      cache.set(key, body.result.data);
    }
    return cache.get(key);
  };
  await checkAnswers(answer);
  g3Done = true;

  const before = upstream.length;
  const bad = [
    ['trending', { period: 'hourly' }],
    ['trending', { period: 'fortnightly' }],
    ['search_products', { q: 'crm', period: 'hourly' }],
    ['search_products', {}],
  ];
  for (const [action, args] of bad) {
    const res = await send(action, args);
    ok(res.status === 400, `${action} ${JSON.stringify(args)} answered ${res.status}, wanted 400`);
  }
  ok(upstream.length === before, `${upstream.length - before} upstream calls were made for refused inputs`);
  return { note: `${cache.size} live answers checked; 4 bad inputs answered 400 with zero upstream calls` };
}));

// ---- G4a
await gatewayAuthLevel(BODY);

// ---- G4b (ranker has no write or spend capability, so this is NOT RUN by design)
await approvalLevel(CONNECTOR, {});

// ---- G5 canary: a plausible wrong answer (trending daily sorted by gain ascending, ranks renumbered) must fail G3's checks
await level('G5', 'canary: a reversed trending list fails the gates', async () => {
  if (!g3Done) return { notRun: 'G3 did not finish against the live upstream, so there are no real answers to alter (run again later)' };
  const wrong = async (action, args) => {
    const key = keyOf(action, args);
    if (!cache.has(key)) throw new Error(`no live answer cached for ${key}`);
    const data = cache.get(key);
    if (action === 'trending' && args.period === 'daily') return data.slice().reverse().map((p, i) => ({ ...p, rank: i + 1 }));
    return data;
  };
  let caught = '';
  await checkAnswers(wrong).then(
    () => {},
    (e) => {
      caught = String(e && e.message ? e.message : e);
    },
  );
  ok(caught !== '', 'a reversed trending list was NOT caught: the gates cannot fail');
  ok(/gain rises/.test(caught), `the reversed list was caught for the wrong reason: ${caught}`);
  return { note: `caught: ${caught}` };
});

// ---- G6
await productionLevel(BODY);

// ---- G7 (needs GATE_APP_TOKEN; without it this is NOT RUN)
await productionAuthedLevel(
  BODY,
  async (status, text) => {
    ok(status === 200, `production answered ${status}`);
    const j = JSON.parse(text);
    checkTrending(j.result && j.result.data, 'daily');
  },
  'a read app token for the ranker',
);

// ---- G8
await inChatLevel();

report(CONNECTOR);
