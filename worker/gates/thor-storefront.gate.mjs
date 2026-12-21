// Release gates for ONE connector: thor-storefront (Thor's own public Storefront API, anonymous, ADR 0106). Run from worker/: bun gates/thor-storefront.gate.mjs
// Shared helpers and the generic levels live in gates/lib.mjs. PASS, FAIL or NOT RUN per level; NOT RUN is never green; exit 1 when any level FAILED.
//
//  G0    catalog          thor-storefront.json lists products_list, product_get, product_price, collections (all read) and the adapter handles each
//  G1    stub tests       the four unit test files for this connector ran (more than zero tests) and pass
//  G2/G3 live upstream    NOT RUN today: a live check needs a real Thor store (slug, storeId, priceChannelId, country, currency), which the shop
//                         owner sets per store. None is in this checkout or the environment, so the contract and the adapter answers are not proven here.
//  G4a   gateway refuses  the real gateway refuses no token, a garbage token and a tampered token (401), an unknown action (404), zero upstream calls
//  G4b   approvals        no write or spend action (the level reports NOT RUN by itself)
//  G5    canary           NOT RUN: it only runs when G3 runs live
//  G6    production       connectors.flisk.si refuses a thor-storefront call without a token with 401 (one polite request)
//  G7    prod authed      a signed app call to production answers the products; NOT RUN without GATE_APP_TOKEN and a store
//  G8    in chat          chat answers a shop question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { existsSync, readFileSync } from 'node:fs';
import { stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, productionAuthedLevel, inChatLevel, level, report, ok, descriptor, catalog } from './lib.mjs';

const NAME = 'thor-storefront';
const CAPABILITIES = ['collections', 'product_get', 'product_price', 'products_list'];

// G0. Same checks as lib.mjs catalogLevel (the exact capability ids, the generated catalog, every id named in the adapter, the access
// list), but the adapter check also accepts an object-map key (`products_list: ...`), the style this adapter uses. lib.mjs only looks for
// the quoted form, so it reports a branch missing that is there. The check is still strict: every id must appear in the adapter.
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
  const access = desc.capabilities.map((c) => `${c.id}:${c.access}`).join(' ');
  ok(desc.capabilities.every((c) => c.access === 'read'), `a non-read capability is listed: ${access}`);
  return { note: `${ids.length} capabilities (${access})` };
});

// The example store used by the stub tests. It is not a live shop: the gateway levels refuse before any upstream call, and G6 is refused before the adapter.
const EXAMPLE_STORE = { slug: 'acme-shop', storeId: 'st_1', priceChannelId: 'pc_1', country: 'DE', currency: 'EUR' };
const readBody = { connector: NAME, action: 'products_list', args: EXAMPLE_STORE };

// The live store, when one exists. Nothing in this checkout or the environment names a Thor store, so it is null.
const LIVE_STORE = null;
const NO_STORE =
  'no live Thor store is set (slug, storeId, priceChannelId, country and currency are set by each shop owner); none is in this checkout or the environment';

// G1
await stubTestsLevel([
  'test/adapters/thor-storefront.test.js',
  'test/thor-storefront-rate-limit.test.js',
  'test/thor-storefront-unsafe-chars.test.js',
  'test/thor-commerce-bidi.test.js',
]);

// G2/G3: one level. It can only run against a live store, so without one it is NOT RUN, never a pass.
await level('G2/G3', 'live upstream: contract and adapter answers', async () => {
  if (!LIVE_STORE) return { notRun: `${NO_STORE}: the live contract and the adapter answers cannot run` };
  // Unreachable today: LIVE_STORE is null. A live check would go here with call() from src/adapters/thor-storefront.js.
  throw new Error('LIVE_STORE is set but the live checks are not written yet');
});

// G4a
await gatewayAuthLevel(readBody);

// G4b: no write or spend action in thor-storefront, so this is NOT RUN by itself.
await approvalLevel(NAME, {});

// G5: the canary wraps call() around the live G3 checks. With no live G3 there is nothing for it to catch.
await level('G5', 'canary: a broken adapter fails the gates', async () => ({ notRun: 'it needs G3 to run live: no live store (see G2/G3)' }));

// G6
await productionLevel(readBody);

// G7: a signed call to production needs a store as well as GATE_APP_TOKEN.
if (!LIVE_STORE) {
  await level('G7', 'production with a signed app token', async () => ({ notRun: `${NO_STORE}; the signed call needs a store too` }));
} else {
  await productionAuthedLevel(
    { connector: NAME, action: 'products_list', args: LIVE_STORE },
    (status, text) => {
      ok(status === 200, `production answered ${status}`);
      const j = JSON.parse(text);
      ok(j.untrusted === true && Array.isArray(j.data?.products), 'production answer has no untrusted-wrapped products list');
    },
    'the store is needed too',
  );
}

// G8
await inChatLevel();

report(NAME);
