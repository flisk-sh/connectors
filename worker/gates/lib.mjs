// Shared helpers for worker/gates/<name>.gate.mjs. A gate prints PASS, FAIL or NOT RUN per level; NOT RUN is never green and a FAIL
// exits 1. The generic levels here (catalog, stub tests, gateway auth and approval, production 401) hold for every connector; each gate
// adds the levels only it can check (the live upstream, the canary).
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { appAuth, harness } from '../test/support.js';
import { fileURLToPath } from 'node:url';

export const results = [];

// The only hosts a gate may reach through the real network. The gateway code under test picks the URL, so it is checked here: a gate
// that needs a new upstream adds its host.
const LIVE_HOSTS = [
  'api.github.com',
  'citable.flisk.si',
  'cloudflare-dns.com',
  'example.com',
  'link-preview.flisk.si',
  'ranker.flisk.si',
  'search.flisk.si',
  'speech.platform.bing.com',
  'studio.flisk.si',
];
export const realFetch = (url, init) => {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !LIVE_HOSTS.includes(target.hostname)) throw new Error(`a gate may not reach ${target.origin}`);
  return fetch(target.href, init);
};

export const ok = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// The catalog lists exactly the capability ids the gate expects.
export function expectCatalogIds(desc, expected) {
  const byName = (a, b) => a.localeCompare(b);
  const ids = desc.capabilities.map((c) => c.id).sort(byName);
  const want = [...expected].sort(byName);
  ok(JSON.stringify(ids) === JSON.stringify(want), `catalog lists ${ids.join(',')}, the gate expects ${want.join(',')}`);
  return ids;
}

// One level. fn returns { note } for a pass, { notRun: reason } when it could not run, or throws for a fail.
export async function level(id, title, fn) {
  try {
    const r = await fn();
    if (r && r.notRun) results.push([id, title, 'NOT RUN', r.notRun]);
    else results.push([id, title, 'PASS', r && r.note ? r.note : '']);
  } catch (e) {
    results.push([id, title, 'FAIL', String(e && e.message ? e.message : e).split('\n')[0].slice(0, 260)]);
  }
}

// A 429 from an upstream or from the flisk.si zone is a rate limit, not a defect: the level is NOT RUN.
export const isRateLimited = (e) => !!e && (e.status === 429 || /\b429\b/.test(String(e.message)));
export async function live(fn) {
  try {
    return await fn();
  } catch (e) {
    if (isRateLimited(e)) return { notRun: 'the upstream answered 429 (rate limit): run again later' };
    throw e;
  }
}

export const descriptor = (name) => JSON.parse(readFileSync(new URL(`../../connectors/${name}.json`, import.meta.url), 'utf8'));
export const catalog = () => createCatalog(CATALOG);

// G0: the JSON is in the generated catalog, ids are what the gate expects, and an adapter (when there is one) has a branch per id.
export async function catalogLevel(name, expectedIds) {
  await level('G0', 'catalog', async () => {
    const desc = descriptor(name);
    const ids = expectCatalogIds(desc, expectedIds);
    ok(catalog().get(name), `${name} is missing from the generated catalog (run bun run build)`);
    const adapter = new URL(`../src/adapters/${name}.js`, import.meta.url);
    if (existsSync(adapter)) {
      const src = readFileSync(adapter, 'utf8');
      const missing = ids.filter((id) => !src.includes(`'${id}'`) && !new RegExp(`(^|[\\s{,])${id.replace(/[-]/g, '\\-')}\\s*:`, 'm').test(src));
      ok(missing.length === 0, `adapter has no branch naming ${missing.join(', ')}`);
    }
    const access = desc.capabilities.map((c) => `${c.id}:${c.access}`).join(' ');
    return { note: `${ids.length} capabilities (${access})` };
  });
}

// G1: the given unit test files ran more than zero tests and all pass.
export async function stubTestsLevel(files) {
  await level('G1', 'stub tests', async () => {
    const r = spawnSync(process.execPath, ['test', ...files], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });
    const out = `${r.stdout}\n${r.stderr}`;
    const pass = Number((out.match(/(\d+) pass/) || [])[1] || 0);
    const fail = Number((out.match(/(\d+) fail/) || [])[1] || 0);
    ok(pass > 0, `zero tests ran in ${files.join(', ')}`);
    ok(r.status === 0 && fail === 0, `${fail} tests fail`);
    return { note: `${pass} tests in ${files.length} files` };
  });
}

// G4a: the real gateway refuses a call with no token, a garbage token and a tampered token (401), and an unknown action (404),
// before any upstream call. `body` is a valid read call for this connector.
export async function gatewayAuthLevel(body) {
  await level('G4a', 'gateway refuses bad callers before any upstream call', async () => {
    let upstream = 0;
    const h = harness({ catalog: catalog(), fetch: async () => { upstream += 1; return new Response('{}', { status: 200 }); } });
    const ip = { 'cf-connecting-ip': '198.51.100.40' };
    const read = await appAuth(['read']);
    ok((await h.post('/api/call', body, { headers: ip })).status === 401, 'no token must be 401');
    ok((await h.post('/api/call', body, { auth: 'App not.a.token', headers: ip })).status === 401, 'a garbage token must be 401');
    ok((await h.post('/api/call', body, { auth: read.slice(0, -4) + 'AAAA', headers: ip })).status === 401, 'a tampered token must be 401');
    ok((await h.post('/api/call', { ...body, action: 'no_such_action' }, { auth: read, headers: ip })).status === 404, 'an unknown action must be 404');
    ok(upstream === 0, `${upstream} upstream calls were made for refused requests`);
    return { note: 'no, garbage and tampered token 401; unknown action 404; zero upstream calls' };
  });
}

// G4b: a write or spend action never runs on a call: a read-only token is refused (403), and a write-scope token gets a 202 pending
// row (or 409 when the connector needs a grant nobody has here). In every case the upstream is never called. `calls` maps an action to
// valid args. Skipped as NOT RUN for a connector with no write or spend action.
export async function approvalLevel(name, calls) {
  const desc = descriptor(name);
  const guarded = desc.capabilities.filter((c) => c.access === 'write' || c.access === 'spend');
  await level('G4b', 'writes and spends wait for a person', async () => {
    if (guarded.length === 0) return { notRun: 'no write or spend capability: nothing to approve' };
    const seen = [];
    for (const cap of guarded) {
      if (!calls[cap.id]) throw new Error(`the gate has no example args for ${cap.id}`);
      let upstream = 0;
      const h = harness({ catalog: catalog(), fetch: async () => { upstream += 1; return new Response('{}', { status: 200 }); } });
      const body = { connector: name, action: cap.id, args: calls[cap.id] };
      const ip = { 'cf-connecting-ip': '198.51.100.41' };
      const ro = await h.post('/api/call', body, { auth: await appAuth(['read']), headers: ip });
      ok(ro.status === 403, `${cap.id} with a read-only token answered ${ro.status}, wanted 403`);
      const scope = cap.access === 'spend' ? ['read', 'spend'] : ['read', 'write'];
      const rw = await h.post('/api/call', body, { auth: await appAuth(scope), headers: ip });
      ok([202, 409, 503].includes(rw.status), `${cap.id} with a ${cap.access} token answered ${rw.status}, wanted 202 pending (or 409/503 when not connected or not enabled)`);
      ok(upstream === 0, `${cap.id} reached the upstream ${upstream} times before any approval`);
      seen.push(`${cap.id} ${rw.status}`);
    }
    return { note: `read token 403; ${seen.join(', ')}; zero upstream calls` };
  });
}

// G6: production answers a call without a token with 401. One request.
export async function productionLevel(body) {
  await level('G6', 'production refuses a call without a token', async () => {
    const res = await fetch('https://connectors.flisk.si/api/call', {
      method: 'POST',
      headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 429) return { notRun: 'production answered a Cloudflare 429 (rate limit): try again later' };
    ok(res.status === 401, `production answered ${res.status} to a call with no token, wanted 401`);
    return { note: '401 without a token' };
  });
}

// G7: production with a signed app token (GATE_APP_TOKEN, never committed). check(status, text) throws on a wrong answer.
export async function productionAuthedLevel(body, check, why = '') {
  await level('G7', 'production with a signed app token', async () => {
    const token = process.env.GATE_APP_TOKEN;
    if (!token) return { notRun: `set GATE_APP_TOKEN to a fresh read-scope fa1 app token (never commit it)${why ? `; ${why}` : ''}` };
    const res = await fetch('https://connectors.flisk.si/api/call', {
      method: 'POST',
      headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json', authorization: `App ${token}` },
      body: JSON.stringify(body),
    });
    if (res.status === 429) return { notRun: 'production answered a Cloudflare 429 (rate limit): try again later' };
    await check(res.status, await res.text());
    return { note: `${res.status}` };
  });
}

export async function inChatLevel() {
  await level('G8', 'in chat, end to end', async () => ({ notRun: 'CONNECTORS_GATEWAY is off in chat, so chat does not call the gateway yet' }));
}

export function report(name) {
  const w = Math.max(...results.map((r) => r[1].length));
  console.log(`\n${name} gates`);
  for (const [id, title, verdict, note] of results) console.log(`${id.padEnd(3)}  ${verdict.padEnd(7)} ${title.padEnd(w)}  ${note}`);
  const failed = results.filter((r) => r[2] === 'FAIL').length;
  const notRun = results.filter((r) => r[2] === 'NOT RUN').length;
  console.log(`\n${failed ? 'GATES FAILED' : 'no gate failed'}: ${results.length - failed - notRun} passed, ${failed} failed, ${notRun} not run${notRun ? ' (not run means not proven)' : ''}`);
  process.exit(failed ? 1 : 0);
}
