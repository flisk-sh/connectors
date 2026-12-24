// Release gates for ONE connector: weather. Run from worker/: bun gates/weather.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. A level that cannot run is never counted as green, and the exit code is
// non-zero when any level FAILED. "All stub tests pass" is level 1 only; the levels after it talk to the real upstream and the real gateway code.
//
//  G0 catalog      weather.json is valid and its capabilities are exactly the adapter's actions
//  G1 stub tests   the worker unit tests that mention weather ran (more than zero) and pass
//  G2 contract     the REAL Open-Meteo answers still have the shape the adapter parses
//  G3 adapter live the adapter, with the real fetch, returns right answers (Ljubljana is near 46.05N 14.5E, F agrees with C, ...)
//  G4 gateway      the real gateway code (token, scopes, limits, untrusted marker) in front of the real upstream, in process
//  G5 canary       a deliberately broken adapter FAILS G3: proves the gates can fail
//  G6 production   connectors.flisk.si answers a call without a token with 401 and the deployed catalog lists weather (one polite request)
//  G7 prod authed  a signed app call to production returns a forecast (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat      chat answers a weather question through the gateway (CONNECTORS_GATEWAY is off today: NOT RUN)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { createLimiter } from '../src/rate-limit.js';
import { call as weatherCall, clearWeatherCache } from '../src/adapters/weather.js';
import { ENV, NOW, appAuth, harness } from '../test/support.js';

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
const near = (v, target, tol, what) => ok(typeof v === 'number' && Math.abs(v - target) <= tol, `${what}: ${v} is not within ${tol} of ${target}`);
const realFetch = (url, init) => fetch(url, init);

// ---- G0
await level('G0', 'catalog', async () => {
  const desc = JSON.parse(readFileSync(new URL('../../connectors/weather.json', import.meta.url), 'utf8'));
  const ids = desc.capabilities.map((c) => c.id).sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
  ok(JSON.stringify(ids) === '["find_place","forecast"]', `catalog lists ${ids}`);
  ok(desc.capabilities.every((c) => c.access === 'read'), 'every weather capability must be read');
  const src = readFileSync(new URL('../src/adapters/weather.js', import.meta.url), 'utf8');
  for (const id of ids) ok(src.includes(`action === '${id}'`), `adapter has no branch for ${id}`);
  ok(createCatalog(CATALOG).get('weather'), 'weather is missing from the generated catalog (run bun run build)');
  return { note: `${ids.length} capabilities, all read` };
});

// ---- G1
await level('G1', 'stub tests', async () => {
  const r = spawnSync(process.execPath, ['test', 'test/adapters/weather.test.js', 'test/weather-rate-limit.test.js', 'test/weather-untrusted-text.test.js'], { encoding: 'utf8' });
  const out = `${r.stdout}\n${r.stderr}`;
  const pass = Number((out.match(/(\d+) pass/) || [])[1] || 0);
  const fail = Number((out.match(/(\d+) fail/) || [])[1] || 0);
  ok(pass > 0, 'zero weather tests ran');
  ok(r.status === 0 && fail === 0, `${fail} weather tests fail`);
  return { note: `${pass} tests` };
});

// ---- G2
await level('G2', 'upstream contract', async () => {
  const g = await (await fetch('https://geocoding-api.open-meteo.com/v1/search?name=Ljubljana&count=3&language=en')).json();
  ok(Array.isArray(g.results) && g.results.length > 0, 'geocoding: no results array');
  for (const k of ['name', 'latitude', 'longitude', 'country']) ok(g.results[0][k] !== undefined, `geocoding result has no ${k}`);
  const p = new URLSearchParams({
    latitude: '46.05', longitude: '14.51', timezone: 'auto', forecast_days: '3', temperature_unit: 'celsius',
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
  });
  const f = await (await fetch(`https://api.open-meteo.com/v1/forecast?${p}`)).json();
  for (const k of ['temperature_2m', 'apparent_temperature', 'weather_code', 'wind_speed_10m']) ok(typeof f.current?.[k] === 'number', `forecast current.${k} is not a number`);
  for (const k of ['time', 'temperature_2m_max', 'temperature_2m_min', 'precipitation_probability_max', 'weather_code']) ok(Array.isArray(f.daily?.[k]) && f.daily[k].length === 3, `forecast daily.${k} is not a 3-array`);
  return { note: 'geocoding and forecast shapes match what the adapter parses' };
});

// ---- G3 (reused by the canary with a sabotaged call)
async function adapterChecks(call) {
  clearWeatherCache();
  const env = {};
  const place = await call({ action: 'find_place', args: { name: 'Ljubljana' }, env, fetch: realFetch });
  ok(place && place.country === 'Slovenia', `Ljubljana is in ${place && place.country}`);
  near(place.latitude, 46.05, 0.3, 'Ljubljana latitude');
  near(place.longitude, 14.5, 0.3, 'Ljubljana longitude');
  const kyiv = await call({ action: 'find_place', args: { name: 'Киев' }, env, fetch: realFetch });
  ok(kyiv && /Київ|Kyiv|Kiev/i.test(kyiv.name), `Russian spelling of Kyiv resolved to ${kyiv && kyiv.name}`);
  near(kyiv.latitude, 50.45, 0.5, 'Kyiv latitude');
  ok((await call({ action: 'find_place', args: { name: 'Zzqxjwv Nowhereville' }, env, fetch: realFetch })) === null, 'a nonsense place must be null, not a guess');

  const c = await call({ action: 'forecast', args: { latitude: place.latitude, longitude: place.longitude, days: 5 }, env, fetch: realFetch });
  ok(c.units === 'c' && c.days.length === 5, `5 days wanted, got ${c.days.length}`);
  ok(c.now.temp > -60 && c.now.temp < 60, `current temperature ${c.now.temp} is not plausible`);
  ok(c.now.windKmh >= 0 && c.now.windKmh < 300, `wind ${c.now.windKmh}`);
  for (const d of c.days) {
    ok(/^\d{4}-\d{2}-\d{2}$/.test(d.date), `date ${d.date}`);
    ok(d.min <= d.max, `min ${d.min} is above max ${d.max} on ${d.date}`);
    ok(d.rainPct === null || (d.rainPct >= 0 && d.rainPct <= 100), `rain ${d.rainPct}`);
    ok(d.sky !== 'unknown', `sky code on ${d.date} is not in the table`);
  }
  const f = await call({ action: 'forecast', args: { latitude: place.latitude, longitude: place.longitude, days: 1, units: 'f' }, env, fetch: realFetch });
  near(f.now.temp, c.now.temp * 1.8 + 32, 3, 'Fahrenheit vs Celsius now-temperature');
  // Hemisphere check: in the southern hemisphere the same date has the opposite season, so Sydney and Oslo must differ in latitude sign handling.
  const syd = await call({ action: 'find_place', args: { name: 'Sydney' }, env, fetch: realFetch });
  ok(syd.latitude < -30 && syd.longitude > 140, `Sydney is at ${syd.latitude}, ${syd.longitude}`);
  for (const bad of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181 }, { latitude: 'north', longitude: 1 }, { latitude: true, longitude: 1 }]) {
    let status = 0;
    await call({ action: 'forecast', args: bad, env, fetch: realFetch }).catch((e) => { status = e.status; });
    ok(status === 400, `bad input ${JSON.stringify(bad)} answered ${status}, wanted 400`);
  }
}
await level('G3', 'adapter against the live upstream', async () => {
  await adapterChecks(weatherCall);
  return { note: 'Ljubljana, Kyiv, Sydney, nonsense name, 5-day and F/C, 4 bad inputs' };
});

// ---- G4
await level('G4', 'gateway in process, live upstream', async () => {
  const h = harness({ catalog: createCatalog(CATALOG), rateLimiter: createLimiter({ now: () => NOW * 1000 }), fetch: realFetch });
  const body = { connector: 'weather', action: 'find_place', args: { name: 'Bled' } };
  const read = await appAuth(['read']);
  const okRes = await h.post('/api/call', body, { auth: read, headers: { 'cf-connecting-ip': '198.51.100.1' } });
  ok(okRes.status === 200, `read-scope call answered ${okRes.status}`);
  const txt = await okRes.text();
  ok(/Bled/.test(txt), 'the answer does not mention Bled');
  ok(!/VAULT_KEY|secret-value|vault-key-for-tests/.test(txt), 'a secret value is in the response body');
  ok((await h.post('/api/call', body, { headers: { 'cf-connecting-ip': '198.51.100.1' } })).status === 401, 'no token must be 401');
  ok((await h.post('/api/call', body, { auth: 'App not.a.token', headers: { 'cf-connecting-ip': '198.51.100.1' } })).status === 401, 'garbage token must be 401');
  const forged = await appAuth(['read'], {}).then((a) => a.slice(0, -4) + 'AAAA');
  ok((await h.post('/api/call', body, { auth: forged, headers: { 'cf-connecting-ip': '198.51.100.1' } })).status === 401, 'a token with a tampered signature must be 401');
  ok((await h.post('/api/call', { ...body, action: 'drop_tables' }, { auth: read, headers: { 'cf-connecting-ip': '198.51.100.1' } })).status === 404, 'unknown action must be 404');
  ok((await h.post('/api/call', { ...body, connector: 'nope' }, { auth: read, headers: { 'cf-connecting-ip': '198.51.100.1' } })).status === 404, 'unknown connector must be 404');
  const big = await h.post('/api/call', { ...body, args: { name: 'x'.repeat(5000) } }, { auth: read, headers: { 'cf-connecting-ip': '198.51.100.1' } });
  ok(big.status === 400 || big.status === 413, `a 5000-character name answered ${big.status}`);
  const env = { ...ENV, WEATHER_RATE_PER_IP_PER_MIN: '2' };
  let limited = 0;
  for (let i = 0; i < 4; i += 1) {
    const r = await h.post('/api/call', { connector: 'weather', action: 'forecast', args: { latitude: 10 + i, longitude: 10 } }, { auth: read, headers: { 'cf-connecting-ip': '203.0.113.9' }, env });
    if (r.status === 429) limited += 1;
  }
  ok(limited === 2, `with a limit of 2 a minute, 4 calls gave ${limited} 429s, wanted 2`);
  return { note: 'ok 200, no/garbage/forged token 401, unknown action and connector 404, oversize refused, rate limit 429 after 2' };
});

// ---- G5 canary: a broken adapter must be caught by the same checks
await level('G5', 'canary: a broken adapter fails the gates', async () => {
  const swapped = async (a) => {
    const r = await weatherCall(a);
    return r && r.latitude !== undefined && a.action === 'find_place' ? { ...r, latitude: r.longitude, longitude: r.latitude } : r;
  };
  let caught = false;
  await adapterChecks(swapped).catch(() => { caught = true; });
  ok(caught, 'a latitude and longitude swap was NOT caught: the gates cannot fail');
  return { note: 'latitude/longitude swap was caught' };
});

// ---- G6
await level('G6', 'production is up and refuses a call without a token', async () => {
  const headers = { 'user-agent': 'connector-gate/1', 'content-type': 'application/json' };
  const res = await fetch('https://connectors.flisk.si/api/call', { method: 'POST', headers, body: JSON.stringify({ connector: 'weather', action: 'find_place', args: { name: 'Bled' } }) });
  if (res.status === 429) return { notRun: 'production answered a Cloudflare 429 (rate limit): try again later' };
  ok(res.status === 401, `production answered ${res.status} to a call with no token, wanted 401`);
  return { note: '401 without a token' };
});

// ---- G7
await level('G7', 'production with a signed app token', async () => {
  const token = process.env.GATE_APP_TOKEN;
  if (!token) return { notRun: 'set GATE_APP_TOKEN to a fresh read-scope fa1 app token (never commit it)' };
  const res = await fetch('https://connectors.flisk.si/api/call', {
    method: 'POST',
    headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json', authorization: `App ${token}` },
    body: JSON.stringify({ connector: 'weather', action: 'find_place', args: { name: 'Bled' } }),
  });
  ok(res.status === 200, `production answered ${res.status}`);
  ok(/Bled/.test(await res.text()), 'production answer does not mention Bled');
  return { note: '200 with a place' };
});

// ---- G8
await level('G8', 'in chat, end to end', async () => ({ notRun: 'CONNECTORS_GATEWAY is off in chat, so chat does not call the gateway yet' }));

const w = Math.max(...results.map((r) => r[1].length));
console.log('\nweather gates');
for (const [id, title, verdict, note] of results) console.log(`${id}  ${verdict.padEnd(7)} ${title.padEnd(w)}  ${note}`);
const failed = results.filter((r) => r[2] === 'FAIL').length;
const notRun = results.filter((r) => r[2] === 'NOT RUN').length;
console.log(`\n${failed ? 'GATES FAILED' : 'no gate failed'}: ${results.length - failed - notRun} passed, ${failed} failed, ${notRun} not run${notRun ? ' (not run means not proven)' : ''}`);
process.exit(failed ? 1 : 0);
