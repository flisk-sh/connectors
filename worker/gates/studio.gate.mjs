// Release gates for ONE connector: studio (studio.flisk.si, ADR 0111). Run from worker/: bun gates/studio.gate.mjs
// Keyless: the adapter answers two links (open_editor, open_pdf_tools) and makes no request itself, so the live levels check the links.
// Each level prints PASS, FAIL or NOT RUN with the reason. NOT RUN is never green; the exit code is non-zero when any level FAILED.
//
//  G0 catalog        studio.json lists open_editor and open_pdf_tools, both read, and the adapter answers each one
//  G1 stub tests     the studio unit tests ran (more than zero) and pass
//  G2 live origin    https://studio.flisk.si/ answers 200 with an HTML page (one GET)
//  G3 live links     the links are exact (origin, path, fragment, no query), 3 bad actions answer 400, and each link answers 200 live (2 GETs)
//  G4a gateway       the real gateway refuses a missing, garbage or tampered token and an unknown action, before any upstream call
//  G4b approval      studio has no write or spend action: NOT RUN by design
//  G5 canary         an editor link pointing at the PDF tools fails the same G3 checks, before any request
//  G6 production     connectors.flisk.si refuses a studio call without a token with 401
//  G7 prod authed   a signed app call to production returns the editor link (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat        chat opens the Studio frame through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import {
  level, ok, live, isRateLimited, realFetch, descriptor, catalog,
  stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, productionAuthedLevel, inChatLevel, report,
} from './lib.mjs';
import { call as studioCall } from '../src/adapters/studio.js';

const ORIGIN = 'https://studio.flisk.si';
const IDS = ['open_editor', 'open_pdf_tools'];
const EXPECT = { open_editor: '#editor', open_pdf_tools: '#merge' };

// One GET to the live studio origin. A redirect is not a 200 and is reported as the failure it is.
async function getPage(url) {
  const res = await fetch(url, { redirect: 'manual', headers: { 'user-agent': 'connector-gate/1' } });
  if (res.status === 429) throw Object.assign(new Error('HTTP 429'), { status: 429 });
  return res;
}

// The answers, then the live links. G5 runs this same function with a broken adapter, so the canary exercises every check G3 makes.
async function adapterChecks(call) {
  const links = new Set();
  for (const [action, hash] of Object.entries(EXPECT)) {
    const answer = await call({ action, args: {}, env: {}, fetch: realFetch });
    ok(answer && Object.keys(answer).join() === 'url', `${action} answered ${JSON.stringify(Object.keys(answer || {}))}, wanted only url`);
    const u = new URL(answer.url);
    ok(u.origin === ORIGIN, `${action} link leaves studio.flisk.si: ${u.origin}`);
    ok(u.pathname === '/', `${action} link path is ${u.pathname}, wanted /`);
    ok(u.hash === hash, `${action} link fragment is ${u.hash}, wanted ${hash}`);
    ok(u.search === '' && u.username === '' && u.password === '', `${action} link carries a query or credentials`);
    links.add(answer.url);
  }
  ok(links.size === IDS.length, 'the two actions answer the same link');
  for (const bad of ['open_all', 'constructor', 'toString']) {
    let status = 0;
    await call({ action: bad, args: {}, env: {}, fetch: realFetch }).catch((e) => { status = e.status; });
    ok(status === 400, `${bad} answered ${status}, wanted 400`);
  }
  for (const id of IDS) {
    const { url } = await call({ action: id, args: {}, env: {}, fetch: realFetch });
    const u = new URL(url);
    u.hash = '';
    const res = await getPage(u.href);
    ok(res.status === 200, `${id} link ${u.href} answered ${res.status}, wanted 200`);
    await res.arrayBuffer();
  }
  return { note: `${IDS.length} links exact and answering 200; 3 bad actions answered 400` };
}

// ---- G0: the catalog ids are exact and read-only, the generated catalog has studio, and the adapter answers each id.
// lib's catalogLevel looks for each id quoted in the adapter source; studio's adapter keys its LINKS object by bare id,
// so that textual check cannot see it. The adapter is checked by calling it instead.
await level('G0', 'catalog', async () => {
  const desc = descriptor('studio');
  const ids = desc.capabilities.map((c) => c.id).sort((a, b) => a.localeCompare(b));
  ok(JSON.stringify(ids) === JSON.stringify([...IDS].sort((a, b) => a.localeCompare(b))), `catalog lists ${ids.join(',')}, the gate expects ${[...IDS].sort((a, b) => a.localeCompare(b)).join(',')}`);
  ok(desc.capabilities.every((c) => c.access === 'read'), 'every studio capability must be read');
  ok(catalog().get('studio'), 'studio is missing from the generated catalog (run bun run build)');
  for (const id of IDS) {
    const answer = await studioCall({ action: id, args: {}, env: {}, fetch: realFetch });
    ok(answer && typeof answer.url === 'string', `the adapter does not answer ${id}`);
  }
  return { note: `${ids.length} capabilities, all read; the adapter answers each` };
});

// ---- G1
await stubTestsLevel(['test/adapters/studio.test.js', 'test/transport-studio.test.js']);

// ---- G2
await level('G2', 'live origin answers 200 with a page', () => live(async () => {
  const res = await getPage(`${ORIGIN}/`);
  ok(res.status === 200, `${ORIGIN}/ answered ${res.status}, wanted 200`);
  const body = await res.text();
  ok(/<html/i.test(body), `${ORIGIN}/ answered 200 but not with an HTML page`);
  return { note: `200, ${body.length} bytes of HTML` };
}));

// ---- G3
await level('G3', 'links are exact and answer 200 live', () => live(() => adapterChecks(studioCall)));

// ---- G4a
await gatewayAuthLevel({ connector: 'studio', action: 'open_editor', args: {} });

// ---- G4b
await approvalLevel('studio', {});

// ---- G5
await level('G5', 'canary: a wrong link fails the gates', async () => {
  const broken = async (a) => {
    const r = await studioCall(a);
    return a.action === 'open_editor' ? { url: r.url.replace('#editor', '#merge') } : r;
  };
  let caught = false;
  let why = '';
  await adapterChecks(broken).catch((e) => { caught = true; why = e; });
  if (caught && isRateLimited(why)) return { notRun: 'studio answered 429 (rate limit): run again later' };
  ok(caught, 'an editor link pointing at the PDF tools was NOT caught: the gates cannot fail');
  return { note: 'editor link pointing at the PDF tools was caught' };
});

// ---- G6
await productionLevel({ connector: 'studio', action: 'open_editor', args: {} });

// ---- G7
await productionAuthedLevel(
  { connector: 'studio', action: 'open_editor', args: {} },
  async (status, text) => {
    ok(status === 200, `production answered ${status}`);
    ok(/https:\/\/studio\.flisk\.si\/#editor/.test(text), 'production answer does not carry the editor link');
  },
  'this level proves the studio adapter is deployed',
);

// ---- G8
await inChatLevel();

report('studio');
