// Release gates for ONE connector: commerce (Thor commerce through login.flisk.si, ADR 0106). Run from worker/: bun gates/commerce.gate.mjs
// Shared helpers and the generic levels live in gates/lib.mjs. PASS, FAIL or NOT RUN per level; NOT RUN is never green; exit 1 when any level FAILED.
//
//  G0    catalog          commerce.json lists the eight capabilities (exact ids) and the adapter names each one
//  G1    stub tests       the commerce unit test files ran (more than zero tests) and pass
//  G2/G3 live upstream    NOT RUN today: a live check needs a login-brokered Thor storefront grant for a shop. login.flisk.si/commerce issues
//                         one per shop through the connect flow, and none is held in this checkout or the environment.
//  G4a   gateway refuses  the real gateway refuses no token, a garbage token and a tampered token (401), an unknown action (404), zero upstream calls
//  G4b   approvals        every write (cart_create, cart_add_line, product_publish, product_update) parks as 202 for a write token once a grant
//                         is stored (the gate seeds a fake grant in its own in-process vault, as test/adapters/commerce.test.js does), is 403 for
//                         a read token, and never reaches Thor before approval
//  G5    canary           NOT RUN: it only runs when G3 runs live
//  G6    production       connectors.flisk.si refuses a commerce call without a token with 401 (one polite request)
//  G7    prod authed      a signed app call to production answers the shop's products; NOT RUN without GATE_APP_TOKEN and a live shop grant
//  G8    in chat          chat answers a shop question through the gateway (CONNECTORS_GATEWAY is off in chat: NOT RUN)
import { existsSync, readFileSync } from 'node:fs';
import { stubTestsLevel, gatewayAuthLevel, productionLevel, productionAuthedLevel, inChatLevel, level, report, ok, descriptor, catalog } from './lib.mjs';
import { appAuth, ENV, NOW, harness } from '../test/support.js';
import { saveGrant } from '../src/vault.js';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';

const NAME = 'commerce';
const CAPABILITIES = [
  'cart_add_line',
  'cart_create',
  'collections',
  'product_get',
  'product_price',
  'product_publish',
  'product_update',
  'products_list',
];
const ACCESS = ['read', 'write', 'spend'];

// G0. Same checks as lib.mjs catalogLevel (the exact capability ids, the generated catalog, every id named in the adapter), but the
// adapter check also accepts an object-map key (`products_list: ...`), the style this adapter's ACTIONS map uses. lib.mjs only looks for
// the quoted form, so it would report a branch missing that is there. The check stays strict: every id must appear in the adapter.
await level('G0', 'catalog', async () => {
  const desc = descriptor(NAME);
  const ids = desc.capabilities.map((c) => c.id).sort((a, b) => a.localeCompare(b));
  ok(JSON.stringify(ids) === JSON.stringify([...CAPABILITIES].sort((a, b) => a.localeCompare(b))), `catalog lists ${ids.join(',')}, the gate expects ${[...CAPABILITIES].sort((a, b) => a.localeCompare(b)).join(',')}`);
  ok(catalog().get(NAME), `${NAME} is missing from the generated catalog (run bun run build)`);
  const adapter = new URL(`../src/adapters/${NAME}.js`, import.meta.url);
  ok(existsSync(adapter), `no adapter at src/adapters/${NAME}.js`);
  const src = readFileSync(adapter, 'utf8');
  const missing = ids.filter((id) => !new RegExp(`(?:'${id}'|\\b${id}\\s*:)`).test(src));
  ok(missing.length === 0, `adapter has no branch naming ${missing.join(', ')}`);
  const bad = desc.capabilities.filter((c) => !ACCESS.includes(c.access)).map((c) => c.id);
  ok(bad.length === 0, `capabilities with an unknown access: ${bad.join(', ')}`);
  const access = desc.capabilities.map((c) => `${c.id}:${c.access}`).join(' ');
  return { note: `${ids.length} capabilities (${access})` };
});

// G1. The commerce unit tests: the adapter's own file, and the README contract for the publish stubs.
await stubTestsLevel(['test/adapters/commerce.test.js', 'test/commerce-publish-readme.test.js']);

// G2/G3: one level. It needs a login-brokered Thor grant for a live shop, which this checkout does not hold, so it is NOT RUN, never a pass.
// Reads are refused without a grant (409 not_connected), so no live check can run here.
await level('G2/G3', 'live upstream: contract and adapter answers', async () => ({
  notRun: 'no login-brokered Thor storefront grant for a live shop: login.flisk.si/commerce issues one per shop through the connect flow, and none is held in this checkout or the environment',
}));

// The read call used by the gateway levels. It is refused before any upstream call (no grant is stored in those harnesses).
const readBody = { connector: NAME, action: 'products_list', args: {} };

// G4a
await gatewayAuthLevel(readBody);

// G4b: every write waits for a person. Unlike lib.mjs approvalLevel, this seeds a stored grant first: without one, a cart write is refused
// 409 not_connected before it parks, and the approval path would not be exercised. The grant is a fake test value sealed in the in-process
// vault (ENV's test key), never sent anywhere.
const FAKE_GRANT = 'gate-fake-storefront-grant';
const GUARDED_ARGS = {
  cart_create: {},
  cart_add_line: { cartId: 'cart-1', variantId: 'v1', quantity: 1 },
  product_publish: { handle: 'wax-candle', title: 'Wax Candle', status: 'draft' },
  product_update: { id: 'p1', title: 'Wax Candle 2' },
};
await level('G4b', 'writes wait for a person', async () => {
  const guarded = descriptor(NAME).capabilities.filter((c) => c.access === 'write' || c.access === 'spend');
  ok(guarded.length > 0, 'the connector lists no write or spend capability: this level cannot prove the approvals');
  const seen = [];
  for (const cap of guarded) {
    const args = GUARDED_ARGS[cap.id];
    if (!args) throw new Error(`the gate has no example args for ${cap.id}`);
    let upstream = 0;
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async () => {
        upstream += 1;
        return new Response('{}', { status: 200 });
      },
    });
    await saveGrant(h.db, ENV, 'alice', NAME, { access: FAKE_GRANT, refresh: '', expires: null }, NOW);
    const body = { connector: NAME, action: cap.id, args };
    const ip = { 'cf-connecting-ip': '198.51.100.42' };
    const ro = await h.post('/api/call', body, { auth: await appAuth(['read']), headers: ip });
    ok(ro.status === 403, `${cap.id} with a read-only token answered ${ro.status}, wanted 403`);
    const scope = cap.access === 'spend' ? ['read', 'spend'] : ['read', 'write'];
    const rw = await h.post('/api/call', body, { auth: await appAuth(scope), headers: ip });
    ok(rw.status === 202, `${cap.id} with a ${cap.access} token and a stored grant answered ${rw.status}, wanted 202 pending`);
    const parked = await rw.json();
    ok(parked && parked.pending && parked.pending.connector === NAME, `${cap.id} 202 carries no pending row for ${NAME}`);
    ok(upstream === 0, `${cap.id} reached the upstream ${upstream} times before any approval`);
    seen.push(`${cap.id} ${rw.status}`);
  }
  return { note: `read token 403 for each; ${seen.join(', ')}; zero upstream calls` };
});

// G5: the canary wraps call() around the live G3 checks. With no live G3 there is nothing for it to catch.
await level('G5', 'canary: a broken adapter fails the gates', async () => ({ notRun: 'it needs G3 to run live: no login-brokered grant for a live shop (see G2/G3)' }));

// G6: production refuses a commerce call without a token. One request.
await productionLevel(readBody);

// G7: a signed call to production needs GATE_APP_TOKEN and a live shop grant. Neither is held here, so it is NOT RUN without a call.
const LIVE_GRANT = null;
if (!process.env.GATE_APP_TOKEN || !LIVE_GRANT) {
  const missing = [];
  if (!process.env.GATE_APP_TOKEN) missing.push('GATE_APP_TOKEN is not set (a fresh read-scope app token, never committed)');
  if (!LIVE_GRANT) missing.push('no live shop grant is held in this checkout');
  await level('G7', 'production with a signed app token', async () => ({ notRun: missing.join('; ') }));
} else {
  await productionAuthedLevel(
    { connector: NAME, action: 'products_list', args: {} },
    (status) => {
      ok(status === 200, `production answered ${status}`);
    },
    'the shop grant is needed too',
  );
}

// G8
await inChatLevel();

report(NAME);
