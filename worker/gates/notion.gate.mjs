// Release gates for ONE connector: notion (kind oauth, ADR 0104). Run from worker/: bun gates/notion.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. A level that cannot run is never counted as green, and the exit code is
// non-zero when any level FAILED.
//
//  G0 catalog         notion.json lists exactly search and create-page, and the adapter has a branch for each
//  G1 stub tests      the notion unit tests ran (more than zero) and pass
//  G2 live upstream   NOT RUN: no live Notion grant exists here (see the reason on the level); G2 and G3 both need one
//  G4a gateway        the real gateway refuses no, garbage and tampered tokens and an unknown action before any upstream call
//  G4b approval       a create-page with a read token is 403; with a write token it parks as 202 and the upstream is never called
//                     (a grant is seeded in process, as gateway test notion-gateway.test.js does, and NOTION_ENABLED is 'true')
//  G6 production      connectors.flisk.si refuses a notion call without a token with 401 (one polite request)
//  G7 prod authed     a signed app search against production returns results (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat         chat answers a notion question through the gateway (CONNECTORS_GATEWAY is off today: NOT RUN)
//
// No G5 canary: the canary wraps a live G3 answer check, and G3 cannot run live here.
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { saveGrant } from '../src/vault.js';
import { NOW, ENV, appAuth, harness } from '../test/support.js';
import {
  level, ok, catalogLevel, stubTestsLevel, gatewayAuthLevel, productionLevel, productionAuthedLevel, inChatLevel, report,
} from './lib.mjs';

const NAME = 'notion';
const ENV_ON = { ...ENV, NOTION_ENABLED: 'true' };
const GRANT = { access: 'gate-notion-access', refresh: 'gate-notion-refresh', expires: NOW + 3600 };
const PARENT = '1d2c3b4a00004000800001234567890a';
const SEARCH = { connector: NAME, action: 'search', args: { query: 'plan' } };
const CREATE = { title: 'Gate check page', parentPageId: PARENT };

// G0: the two capability ids, and an adapter branch for each.
await catalogLevel(NAME, ['search', 'create-page']);

// G1: the three test files that cover the notion adapter, its gateway path and the enable flag.
await stubTestsLevel([
  'test/adapters/notion.test.js',
  'test/adapters/notion-gateway.test.js',
  'test/connect-enabled-flag.test.js',
]);

// G2: the live upstream. Both G2 (contract) and G3 (answers) need a real Notion access token for a person who shared pages with the
// Flisk integration. None exists: the notion connector is off (NOTION_ENABLED is not 'true' in the Worker env), the provider app is not
// registered (connectors/notion.json status is "soon", and its token exchange needs a client secret the gateway does not send yet), and
// no person has connected a Notion account. So there is no live answer to check; this stays NOT RUN until a grant exists.
await level('G2', 'live Notion upstream (contract and answers)', async () => ({
  notRun: "no live Notion grant: NOTION_ENABLED is not 'true' in the Worker env, the provider app is not registered, and no person has connected a Notion account (no access token for api.notion.com)",
}));

// G4a: the real gateway refuses bad callers before any upstream call. A valid read call is the search.
await gatewayAuthLevel(SEARCH);

// G4b: create-page is a write. Same checks as approvalLevel in lib.mjs (read token 403, write token parks as 202, zero upstream calls),
// but with the grant seeded and NOTION_ENABLED on, so the write reaches the approval step. lib.mjs's approvalLevel does not seed
// a grant, so it would answer 503 here and prove less.
await level('G4b', 'writes and spends wait for a person', async () => {
  const cap = ['create-page'];
  const seen = [];
  let upstream = 0;
  const h = harness({
    catalog: createCatalog(CATALOG),
    fetch: async () => { upstream += 1; return new Response('{}', { status: 200 }); },
  });
  // The grant belongs to the person the test app token names (its login is 'alice' in test/support.js); any other login gets 409.
  await saveGrant(h.db, ENV, 'alice', NAME, GRANT, NOW);
  const body = { connector: NAME, action: cap[0], args: CREATE };
  const ip = { 'cf-connecting-ip': '198.51.100.41' };
  const ro = await h.post('/api/call', body, { auth: await appAuth(['read']), headers: ip, env: ENV_ON });
  ok(ro.status === 403, `${cap[0]} with a read-only token answered ${ro.status}, wanted 403`);
  const rw = await h.post('/api/call', body, { auth: await appAuth(['read', 'write']), headers: ip, env: ENV_ON });
  ok(rw.status === 202, `${cap[0]} with a write token answered ${rw.status}, wanted 202 pending`);
  const { pending } = await rw.json();
  ok(pending && pending.connector === NAME && pending.action === cap[0], `the 202 is not a pending ${cap[0]} row`);
  ok(upstream === 0, `${cap[0]} reached the upstream ${upstream} times before any approval`);
  seen.push(`${cap[0]} ${rw.status}`);
  return { note: `read token 403; ${seen.join(', ')} with grant seeded; zero upstream calls` };
});

// G6: production refuses a notion call without a token. One request.
await productionLevel(SEARCH);

// G7: a signed app search against production. Needs GATE_APP_TOKEN. A 503 (connector off in production) is a FAIL here, not a pass:
// a search that does not return results is not proof the connector works.
await productionAuthedLevel(SEARCH, async (status, text) => {
  ok(status === 200, `production answered ${status} to a notion search, wanted 200 with results`);
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('production answered a notion search with non-JSON'); }
  ok(Array.isArray(j?.result?.data?.results), 'production search answer has no results array');
  return { note: `200 with ${j.result.data.results.length} results` };
}, 'the notion grant for the signed-in test person must exist in production and NOTION_ENABLED must be true');

// G8: in chat, end to end.
await inChatLevel();

report(NAME);
