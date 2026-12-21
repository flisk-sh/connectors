// Release gates for ONE connector: web-search (ADR 0108). Run from worker/: bun gates/web-search.gate.mjs
// Same levels and shared helpers as gates/weather.gate.mjs and gates/maps.gate.mjs (lib.mjs). PASS, FAIL or NOT RUN per level;
// NOT RUN is never green; the exit code is non-zero when any level FAILED.
// Keyless: no key, no account, no user grant. The live levels call search.flisk.si and public pages. About 8 live calls per run
// (a Cloudflare 429 is NOT RUN, never a pass or a fail).
//
//  G0  catalog       web-search.json lists search, lookup, mentions and read, and the adapter has a branch for each
//  G1  stub tests   the four web-search test files ran (more than zero) and pass
//  G2  contract     the REAL search.flisk.si answer and a public page still have the shape the adapter parses
//  G3  adapter live the adapter, with the real fetch: a search is about its question, example.com reads "Example Domain",
//                   the private-address guard refuses 127.0.0.1 and a name that resolves to 127.0.0.1 with zero fetches to them,
//                   and 5 bad inputs answer 400 without an upstream call
//  G4a gateway       the real gateway code: no, garbage and tampered token 401, unknown action 404, zero upstream calls
//  G4b approval      no write or spend capability: NOT RUN by itself
//  G5  canary        the G3 checks, run on a recorded answer with one plausible-but-wrong search answer, must catch it
//  G6  production    connectors.flisk.si refuses a web-search call without a token with 401
//  G7  prod authed   a signed app call to production returns an answer about the question (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8  in chat       chat answers a web question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { call as adapterCall } from '../src/adapters/web-search.js';
import {
  ok, level, live, realFetch, catalogLevel, stubTestsLevel, gatewayAuthLevel, approvalLevel,
  productionLevel, productionAuthedLevel, inChatLevel, report,
} from './lib.mjs';

const NAME = 'web-search';
const QUESTION = 'Eiffel Tower height';
const BODY = { connector: NAME, action: 'search', args: { query: QUESTION } };

// ---- G0
await catalogLevel(NAME, ['lookup', 'mentions', 'read', 'search']);

// ---- G1
await stubTestsLevel([
  'test/adapters/web-search.test.js',
  'test/adapters/web-search-embedded-ipv4.test.js',
  'test/adapters/web-search-embedded-v4.test.js',
  'test/web-search-catalog.test.js',
]);

// Answers recorded from the live G3 run, replayed by the G5 canary so the canary costs no extra live calls.
const recorded = new Map();
let g3Live = false;
const keyOf = (url, init) => `${init?.method || 'GET'} ${String(url)} ${typeof init?.body === 'string' ? init.body : ''}`;
const recordingFetch = async (url, init) => {
  const res = await realFetch(url, init);
  const body = await res.clone().text();
  recorded.set(keyOf(url, init), { status: res.status, body, type: res.headers.get('content-type') || 'text/plain' });
  return res;
};
const replayFetch = async (url, init) => {
  const e = recorded.get(keyOf(url, init));
  if (!e) throw new Error(`replay: no recorded answer for ${String(url)}`);
  return new Response(e.body, { status: e.status, headers: { 'content-type': e.type } });
};

// ---- G2: the real upstreams still answer in the shape the adapter parses
await level('G2', 'upstream contract', () => live(async () => {
  const res = await realFetch('https://search.flisk.si/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'flisk-connectors-gate/1' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_web', arguments: { q: QUESTION } } }),
  });
  if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
  ok(res.ok, `search.flisk.si/mcp answered ${res.status}`);
  const raw = await res.text();
  let j = null;
  try {
    j = JSON.parse(raw);
  } catch {
    const line = raw.split('\n').find((l) => l.startsWith('data:'));
    ok(line, 'search.flisk.si answer is neither JSON nor a server-sent data line');
    j = JSON.parse(line.slice(5));
  }
  const out = j?.result;
  ok(out && !out.isError, 'search.flisk.si gave no result, or a notice instead of results');
  const data = out.structuredContent;
  ok(Array.isArray(data?.results) && data.results.length > 0, 'structuredContent.results is not a non-empty list');
  for (const k of ['title', 'url', 'snippet']) ok(typeof data.results[0][k] === 'string', `results[0].${k} is not a string`);
  ok(/^https?:\/\//.test(data.results[0].url), 'results[0].url is not an http(s) address');

  const page = await realFetch('https://example.com/', { headers: { 'user-agent': 'flisk-connectors-gate/1' }, redirect: 'manual' });
  if (page.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
  ok(page.status === 200, `example.com answered ${page.status}`);
  ok((await page.text()).includes('Example Domain'), 'example.com no longer says "Example Domain"');
  return { note: `search.flisk.si answers results with title, url, snippet; example.com answers 200 with its text` };
}));

// ---- G3 (reused by the canary with a replayed answer)
// Every fetch the adapter makes goes through `underlying` and is counted here. Guard checks read the count.
async function answerChecks(call, underlying) {
  const seen = [];
  const f = (url, init) => {
    seen.push(String(url));
    return underlying(url, init);
  };
  // Where a DNS-over-HTTPS lookup failed, the answer is not proven: NOT RUN, never a pass or a fail.
  const dnsGuard = (e) => {
    if (e && e.status === 502 && /could not resolve/.test(String(e.message))) {
      throw Object.assign(new Error(e.message), { notRun: 'the DNS-over-HTTPS lookup failed (could not resolve the host): run again later' });
    }
    throw e;
  };

  const s = await call({ action: 'search', args: { query: QUESTION }, env: {}, fetch: f }).catch(dnsGuard);
  ok(Array.isArray(s.results) && s.results.length >= 1 && s.results.length <= 6, `${s.results && s.results.length} results, wanted 1 to 6`);
  for (const r of s.results) {
    ok(/^https:\/\//.test(r.url), `result link is not https: ${r.url}`);
    ok(typeof r.title === 'string' && r.title.length > 0, 'a result has no title');
    ok(typeof r.snippet === 'string', 'a result snippet is not a string');
    ok(r.source === 'search.flisk.si', `result source is ${r.source}`);
  }
  ok(new Set(s.results.map((r) => r.url)).size === s.results.length, 'the same link is listed twice');
  ok(s.results.some((r) => /eiffel/i.test(`${r.title} ${r.snippet}`)), 'no result mentions the Eiffel Tower: the answer is not about the question');

  const p = await call({ action: 'read', args: { url: 'https://example.com/' }, env: {}, fetch: f }).catch(dnsGuard);
  ok(p.host === 'example.com' && p.url === 'https://example.com/', `read answered ${p.url}`);
  ok(Array.isArray(p.items) && p.items.length === 0, 'an HTML page came back with feed items');
  ok(typeof p.text === 'string' && p.text.includes('Example Domain'), 'the page text does not say "Example Domain"');

  // Private-address guard, live: a literal address is refused with zero fetches; a public-looking name that resolves to
  // 127.0.0.1 (localtest.me) is refused with zero fetches to that name.
  for (const [url, what] of [['https://127.0.0.1/', 'a literal loopback address'], ['https://localtest.me/', 'a name that resolves to 127.0.0.1']]) {
    seen.length = 0;
    const st = await call({ action: 'read', args: { url }, env: {}, fetch: f }).then(() => 200, (e) => (e.status === 502 ? dnsGuard(e) : e.status));
    ok(st === 400, `${what} (${url}) answered ${st}, wanted 400`);
    const toTarget = seen.filter((u) => { try { return new URL(u).hostname === new URL(url).hostname; } catch { return false; } });
    ok(toTarget.length === 0, `${toTarget.length} fetches reached ${new URL(url).hostname} before the refusal`);
  }

  // Bad input answers 400 before any upstream call.
  for (const [action, args] of [['search', { query: '' }], ['search', {}], ['read', { url: 'ftp://example.com/' }], ['read', { url: 'not a url' }], ['read', { url: 'http://localhost/' }]]) {
    seen.length = 0;
    const st = await call({ action, args, env: {}, fetch: f }).then(() => 200, (e) => e.status);
    ok(st === 400, `${action} ${JSON.stringify(args)} answered ${st}, wanted 400`);
    ok(seen.length === 0, `${action} ${JSON.stringify(args)} made ${seen.length} fetches before the 400`);
  }
}

await level('G3', 'adapter against the live upstream', () => live(async () => {
  try {
    await answerChecks(adapterCall, recordingFetch);
  } catch (e) {
    if (e.notRun) return { notRun: e.notRun };
    throw e;
  }
  g3Live = true;
  return { note: `search "${QUESTION}" is about the Eiffel Tower; example.com reads "Example Domain"; 127.0.0.1 and localtest.me refused 400 with no fetch to the target; 5 bad inputs answered 400` };
}));

// ---- G4a
await gatewayAuthLevel(BODY);

// ---- G4b (no write or spend capability: NOT RUN by itself)
await approvalLevel(NAME, {});

// ---- G5 canary: the same checks must catch one plausible-but-wrong search answer. The control replay must pass first, so a
// failure of the canary cannot be blamed on a replay that never matched the live answers.
await level('G5', 'canary: a wrong answer fails the gates', async () => {
  if (!g3Live) return { notRun: 'G3 did not run live, so there are no recorded answers to replay' };
  await answerChecks(async (a) => adapterCall(a), replayFetch);
  const wrong = async (a) => {
    const r = await adapterCall(a);
    return a.action === 'search' ? { results: r.results.map((x) => ({ ...x, title: 'Cooking pasta at home', snippet: 'Boil water and add salt.' })) } : r;
  };
  let caught = null;
  await answerChecks(wrong, replayFetch).catch((e) => { caught = e.message; });
  ok(caught, 'a search answer about pasta for the Eiffel question was NOT caught: the gates cannot fail');
  return { note: `control replay passed; wrong answer caught: ${caught}` };
});

// ---- G6
await productionLevel(BODY);

// ---- G7
await productionAuthedLevel(BODY, (status, text) => {
  ok(status === 200, `production answered ${status}`);
  ok(/eiffel/i.test(text), 'production answer does not mention the Eiffel Tower');
}, 'web-search needs no grant, so the token only has to be a read-scope app token');

// ---- G8
await inChatLevel();

report(NAME);
