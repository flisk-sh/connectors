// Release gates for ONE connector: maps (maps.flisk.si, ADR 0107). Run from worker/: bun run gate:maps
// Same levels as gates/weather.gate.mjs: PASS, FAIL or NOT RUN per level, NOT RUN is never green, exit 1 when any level FAILED.
// It makes about a dozen live calls to maps.flisk.si on purpose: more trips the zone's rate limit (Cloudflare 429, error 1027).
//
//  G0 catalog       maps.json lists find_place, directions and day_out, all read, and the adapter handles exactly those
//  G1 stub tests    the maps unit tests ran (more than zero) and pass
//  G2 contract      the REAL maps.flisk.si MCP and /api/dayout answers still have the shape the adapter parses
//  G3 adapter live  find_place and directions give right answers (Ljubljana to Bled is about 55 km), bad input is 400
//  G3b day_out works day_out in a region maps.flisk.si has built (Amsterdam) returns places, all within the asked km
//  G3c coverage     day_out near Ljubljana returns places. FAIL until the nightly Places job in flisk-sh/maps builds Slovenia:
//                   a user asking there gets nothing today, so the gap stays visible instead of being hidden behind G3b
//  G4 gateway       the real gateway code in front of the live upstream: token, tampered token, unknown action, oversize
//  G5 canary        a broken adapter (distance in metres reported as km) fails G3
//  G6 production    connectors.flisk.si refuses a maps call without a token with 401
//  G7 prod authed   a signed app call to production returns a place (needs GATE_APP_TOKEN; proves the MAPS service binding)
//  G8 in chat       chat answers a maps question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { call as mapsCall } from '../src/adapters/maps.js';
import { appAuth, harness } from '../test/support.js';

const results = [];
const level = async (id, title, fn) => {
  try {
    const r = await fn();
    if (r && r.notRun) results.push([id, title, 'NOT RUN', r.notRun]);
    else results.push([id, title, 'PASS', r && r.note ? r.note : '']);
  } catch (e) {
    results.push([id, title, 'FAIL', String(e && e.message ? e.message : e).split('\n')[0].slice(0, 240)]);
  }
};
const ok = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const realFetch = (url, init) => fetch(url, init);
// A 429 from the zone is the rate limit, not a defect: the level is NOT RUN, never a pass or a fail.
const limited = (e) => e && (e.status === 429 || /HTTP 429/.test(String(e.message)));
const live = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    if (limited(e)) return { notRun: 'maps.flisk.si answered 429 (rate limit): run again later' };
    throw e;
  }
};

// ---- G0
await level('G0', 'catalog', async () => {
  const desc = JSON.parse(readFileSync(new URL('../../connectors/maps.json', import.meta.url), 'utf8'));
  const ids = desc.capabilities.map((c) => c.id).sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
  ok(JSON.stringify(ids) === '["day_out","directions","find_place"]', `catalog lists ${ids}`);
  ok(desc.capabilities.every((c) => c.access === 'read'), 'every maps capability must be read');
  const src = readFileSync(new URL('../src/adapters/maps.js', import.meta.url), 'utf8');
  for (const id of ids) ok(src.includes(`action === '${id}'`), `adapter has no branch for ${id}`);
  ok(createCatalog(CATALOG).get('maps'), 'maps is missing from the generated catalog (run bun run build)');
  return { note: `${ids.length} capabilities, all read` };
});

// ---- G1
await level('G1', 'stub tests', async () => {
  const r = spawnSync(process.execPath, ['test', 'test/adapters/maps.test.js'], { encoding: 'utf8' });
  const out = `${r.stdout}\n${r.stderr}`;
  const pass = Number((out.match(/(\d+) pass/) || [])[1] || 0);
  const fail = Number((out.match(/(\d+) fail/) || [])[1] || 0);
  ok(pass > 0, 'zero maps tests ran');
  ok(r.status === 0 && fail === 0, `${fail} maps tests fail`);
  return { note: `${pass} tests` };
});

// ---- G2
await level('G2', 'upstream contract', () => live(async () => {
  const res = await fetch('https://maps.flisk.si/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
  ok(res.ok, `MCP tools/list answered ${res.status}`);
  const text = await res.text();
  for (const tool of ['find_place', 'get_directions']) ok(text.includes(`"${tool}"`), `maps.flisk.si/mcp no longer lists ${tool}`);
  const d = await fetch('https://maps.flisk.si/api/dayout?near=Ljubljana');
  if (d.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
  const j = await d.json();
  for (const k of ['near', 'date', 'weather', 'count', 'places']) ok(j[k] !== undefined, `/api/dayout has no ${k}`);
  ok(Array.isArray(j.places), '/api/dayout places is not a list');
  return { note: 'MCP lists find_place and get_directions; /api/dayout has near, date, weather, count, places' };
}));

// ---- G3 (reused by the canary)
async function adapterChecks(call) {
  const env = {};
  const found = await call({ action: 'find_place', args: { q: 'pharmacy Ljubljana' }, env, fetch: realFetch });
  ok(Array.isArray(found.places) && found.places.length > 0, 'find_place "pharmacy Ljubljana" found nothing');
  ok(found.places.length <= 5, `find_place returned ${found.places.length} places, at most 5`);
  ok(found.places.some((p) => /Ljubljana/.test(p.address || '')), 'no pharmacy result has a Ljubljana address');
  ok(found.places.every((p) => !p.mapUrl || p.mapUrl.startsWith('https://maps.flisk.si/')), 'a map link leaves maps.flisk.si');

  const route = await call({ action: 'directions', args: { from: 'Ljubljana', to: 'Bled' }, env, fetch: realFetch });
  const km = Number((String(route.summary).match(/([\d.]+)\s*km/) || [])[1]);
  ok(km > 40 && km < 75, `Ljubljana to Bled by car is ${km} km, wanted 40 to 75 (it is about 55)`);
  ok(route.profile === 'car', `default profile is ${route.profile}`);
  ok(Array.isArray(route.steps) && route.steps.length > 3 && route.steps.length <= 100, `${route.steps && route.steps.length} steps`);
  ok(route.steps.every((s) => typeof s.text === 'string' && s.text.length <= 200), 'a step text is missing or over 200 characters');

  for (const [action, args] of [['find_place', { q: '' }], ['directions', { from: 'A', to: 'B', profile: 'rocket' }], ['day_out', { near: 'Bled', km: 7 }], ['day_out', { near: 'Bled', date: '2026-02-30' }], ['nope', {}]]) {
    let status = 0;
    await call({ action, args, env, fetch: realFetch }).catch((e) => { status = e.status; });
    ok(status === 400, `${action} ${JSON.stringify(args)} answered ${status}, wanted 400`);
  }
}
await level('G3', 'adapter against the live upstream', () => live(async () => {
  await adapterChecks(mapsCall);
  return { note: 'pharmacy in Ljubljana, Ljubljana to Bled distance and steps, 5 bad inputs answered 400' };
}));

// ---- G3b: the capability itself, in a region whose places are built (Amsterdam; see maps.flisk.si/places/w/index.json).
await level('G3b', 'day_out returns places in a built region', () => live(async () => {
  const r = await mapsCall({ action: 'day_out', args: { near: 'Amsterdam', km: 25 }, env: {}, fetch: realFetch });
  ok(r.built, 'maps.flisk.si says Amsterdam is not built: pick another built region from https://maps.flisk.si/places/w/index.json');
  ok(r.places.length > 0, `day_out near Amsterdam within 25 km returned 0 places although the region is built (count ${r.count})`);
  ok(r.places.every((p) => typeof p.km === 'number'), 'a place has no distance, so the 25 km limit cannot be checked');
  const far = r.places.filter((p) => p.km > 25);
  ok(far.length === 0, `${far.length} places are further than the asked 25 km (first: ${far[0] && far[0].name} at ${far[0] && far[0].km} km)`);
  ok(r.places.every((p) => typeof p.name === 'string' && p.name.length > 0), 'a place has no name');
  return { note: `${r.places.length} places (count ${r.count}), all within 25 km` };
}));

// ---- G3c: coverage where the gates and the first users are. Kept separate from G3b so a data gap is not read as a code bug.
await level('G3c', 'day_out covers Ljubljana', () => live(async () => {
  const r = await mapsCall({ action: 'day_out', args: { near: 'Ljubljana', km: 50 }, env: {}, fetch: realFetch });
  ok(r.places.length > 0, `day_out near Ljubljana within 50 km returned 0 places (${r.built ? 'region built' : 'Slovenia is not built yet: the nightly Places job in flisk-sh/maps adds 2 regions a night'})`);
  return { note: `${r.places.length} places` };
}));

// ---- G4
await level('G4', 'gateway in process, live upstream', () => live(async () => {
  const h = harness({ catalog: createCatalog(CATALOG), fetch: realFetch });
  const body = { connector: 'maps', action: 'find_place', args: { q: 'Bled castle' } };
  const ip = { 'cf-connecting-ip': '198.51.100.21' };
  const read = await appAuth(['read']);
  const res = await h.post('/api/call', body, { auth: read, headers: ip });
  if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
  ok(res.status === 200, `read-scope call answered ${res.status}`);
  const txt = await res.text();
  ok(/Bled/i.test(txt), 'the answer does not mention Bled');
  ok(!/secret-value|vault-key-for-tests/.test(txt), 'a secret value is in the response body');
  ok((await h.post('/api/call', body, { headers: ip })).status === 401, 'no token must be 401');
  const forged = read.slice(0, -4) + 'AAAA';
  ok((await h.post('/api/call', body, { auth: forged, headers: ip })).status === 401, 'a tampered token must be 401');
  ok((await h.post('/api/call', { ...body, action: 'delete_map' }, { auth: read, headers: ip })).status === 404, 'unknown action must be 404');
  const big = await h.post('/api/call', { ...body, args: { q: 'x'.repeat(5000) } }, { auth: read, headers: ip });
  ok(big.status === 400 || big.status === 413, `a 5000-character query answered ${big.status}`);
  return { note: 'ok 200, no and tampered token 401, unknown action 404, oversize refused' };
}));

// ---- G5
await level('G5', 'canary: a broken adapter fails the gates', async () => {
  const broken = async (a) => {
    const r = await mapsCall(a);
    return a.action === 'directions' ? { ...r, summary: String(r.summary).replace(/([\d.]+)\s*km/, (_, n) => `${Number(n) * 1000} km`) } : r;
  };
  let caught = false;
  let why = '';
  await adapterChecks(broken).catch((e) => { caught = true; why = e.message; });
  if (/429/.test(why)) return { notRun: 'maps.flisk.si answered 429 (rate limit)' };
  ok(caught, 'a distance reported 1000 times too large was NOT caught: the gates cannot fail');
  return { note: 'a 1000x distance was caught' };
});

// ---- G6
await level('G6', 'production refuses a call without a token', async () => {
  const res = await fetch('https://connectors.flisk.si/api/call', {
    method: 'POST',
    headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json' },
    body: JSON.stringify({ connector: 'maps', action: 'find_place', args: { q: 'Bled' } }),
  });
  if (res.status === 429) return { notRun: 'production answered a Cloudflare 429 (rate limit): try again later' };
  ok(res.status === 401, `production answered ${res.status} to a call with no token, wanted 401`);
  return { note: '401 without a token' };
});

// ---- G7
await level('G7', 'production with a signed app token', async () => {
  const token = process.env.GATE_APP_TOKEN;
  if (!token) return { notRun: 'set GATE_APP_TOKEN to a fresh read-scope fa1 app token (never commit it); this is the level that proves the MAPS binding' };
  const res = await fetch('https://connectors.flisk.si/api/call', {
    method: 'POST',
    headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json', authorization: `App ${token}` },
    body: JSON.stringify({ connector: 'maps', action: 'find_place', args: { q: 'Bled castle' } }),
  });
  ok(res.status === 200, `production answered ${res.status}`);
  ok(/Bled/i.test(await res.text()), 'production answer does not mention Bled');
  return { note: '200 with a place' };
});

// ---- G8
await level('G8', 'in chat, end to end', async () => ({ notRun: 'CONNECTORS_GATEWAY is off in chat, so chat does not call the gateway yet' }));

const w = Math.max(...results.map((r) => r[1].length));
console.log('\nmaps gates');
for (const [id, title, verdict, note] of results) console.log(`${id.padEnd(3)}  ${verdict.padEnd(7)} ${title.padEnd(w)}  ${note}`);
const failed = results.filter((r) => r[2] === 'FAIL').length;
const notRun = results.filter((r) => r[2] === 'NOT RUN').length;
console.log(`\n${failed ? 'GATES FAILED' : 'no gate failed'}: ${results.length - failed - notRun} passed, ${failed} failed, ${notRun} not run${notRun ? ' (not run means not proven)' : ''}`);
process.exit(failed ? 1 : 0);
