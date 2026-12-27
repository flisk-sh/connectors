// Release gates for ONE connector: link-preview (link-preview.flisk.si, ADR 0125). Run from worker/: bun gates/link-preview.gate.mjs
// PASS, FAIL or NOT RUN per level, NOT RUN is never green, exit 1 when any level FAILED. No adapter: the generic GET transport
// calls https://link-preview.flisk.si/api/check (keyless, read only). G2, G3 and G5 make a few live calls.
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
  productionAuthedLevel,
  productionLevel,
  realFetch,
  report,
  stubTestsLevel,
} from './lib.mjs';

const ORIGIN = 'https://link-preview.flisk.si/api/check?url=';
const EXAMPLE = 'https://example.com';
const body = { connector: 'link-preview', action: 'check', args: { url: EXAMPLE } };
const rateLimited = (r) => {
  if (r.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
};

// The score is the sum of the check points over a 0 to 100 scale, so a wrong score is caught.
function checkAnswer(d) {
  ok(d && d.url === `${EXAMPLE}/`, `the answer is about ${d && d.url}, not ${EXAMPLE}/`);
  ok(d.scored === true && Number.isInteger(d.score), 'the page was not scored');
  ok(Array.isArray(d.checks) && Array.isArray(d.platforms) && Array.isArray(d.tags), 'checks, platforms or tags is missing');
  const sum = (k) => d.checks.reduce((a, c) => a + c[k], 0);
  ok(sum('points') === d.score, `score ${d.score} is not the sum of the check points (${sum('points')})`);
  ok(sum('max') === 100, `the checks add up to ${sum('max')} possible points, wanted 100`);
}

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
  const call = (args) => h.post('/api/call', { ...body, args }, { auth, headers: { 'cf-connecting-ip': '198.51.100.61' } });
  const res = await call({ url: EXAMPLE });
  rateLimited(res);
  ok(res.status === 200, `example.com answered ${res.status}, wanted 200`);
  const { result } = await res.json();
  ok(result && result.untrusted === true && result.source === 'link-preview', 'the answer is not wrapped as untrusted link-preview data');
  checkAnswer(result.data);
  for (const args of [{}, { url: '' }, { url: 'http://' }, { url: EXAMPLE, fresh: 'yes' }]) {
    const r = await call(args);
    rateLimited(r);
    ok(r.status === 400, `${JSON.stringify(args)} answered ${r.status}, wanted 400`);
  }
  const stray = urls.find((u) => !u.startsWith(ORIGIN));
  ok(!stray, `a call left the link-preview origin: ${stray}`);
  return { note: `example.com score ${result.data.score}, 4 bad inputs answered 400` };
}

let g3Live = false;

await catalogLevel('link-preview', ['check', 'post']);
await stubTestsLevel(['test/service-binding-http.test.js']);

await level('G2', 'upstream contract', () =>
  live(async () => {
    const res = await realFetch(`${ORIGIN}${encodeURIComponent(EXAMPLE)}`, { headers: { accept: 'application/json' }, redirect: 'manual' });
    rateLimited(res);
    ok(res.ok, `link-preview answered ${res.status}`);
    checkAnswer(await res.json());
    return { note: 'url, scored, score, checks, platforms and tags' };
  }),
);

await level('G3', 'gateway against the live upstream', () =>
  live(async () => {
    const out = await gatewayChecks(realFetch);
    g3Live = true;
    return out;
  }),
);

await gatewayAuthLevel(body);
await approvalLevel('link-preview', {});

await level('G5', 'canary: a plausible-but-wrong answer fails the gates', async () => {
  if (!g3Live) return { notRun: 'G3 did not run against the live upstream, so there is no live check to canary' };
  const wrong = { url: `${EXAMPLE}/`, scored: true, score: 88, checks: [{ points: 6, max: 100 }], platforms: [], tags: [] };
  let caught = '';
  await gatewayChecks(async () => new Response(JSON.stringify(wrong), { status: 200 })).catch((e) => {
    caught = String(e.message);
  });
  ok(/sum of the check points/.test(caught), `a wrong score was not caught: ${caught || 'no failure'}`);
  return { note: `caught: ${caught}` };
});

await productionLevel(body);
await productionAuthedLevel(
  body,
  (status, text) => {
    ok(status === 200, `production answered ${status}`);
    checkAnswer(JSON.parse(text).result.data);
  },
  'this is the level that proves the LINK_PREVIEW binding',
);
await inChatLevel();

report('link-preview');
