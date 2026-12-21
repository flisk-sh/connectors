// Release gates for ONE connector: thor (Thor Commerce Admin, read only, direct OAuth with PKCE, ADR 0106). Run from worker/: bun gates/thor.gate.mjs
// Shared helpers and the generic levels live in gates/lib.mjs. PASS, FAIL or NOT RUN per level; NOT RUN is never green; exit 1 when any level FAILED.
//
//  G0    catalog          thor.json lists projects_list, schema_describe, admin_query, discover_store (all read) and the adapter handles each
//  G1    stub tests       test/adapters/thor.test.js ran (more than zero tests) and passes
//  G2/G3 live upstream    NOT RUN today: a live check needs a Thor admin grant (the merchant approves on auth.thorcommerce.io and the worker
//                         stores the access token in the vault). No such grant exists for this gate, and no Thor token is set in the environment,
//                         so the upstream contract and the adapter answers are not proven here. Nothing live is called.
//  G4a   gateway refuses  the real gateway refuses no token, a garbage token and a tampered token (401), an unknown action (404), zero upstream calls
//  G4b   approvals        no write or spend action in thor.json (mutate_graphql is not part of this connector): the level reports NOT RUN by itself
//  G4c   admin_query      the real gateway refuses a mutation or subscription document in admin_query with 400, and zero upstream calls; a plain
//                         read document is not refused as a mutation
//  G5    canary           NOT RUN: it only runs when G3 runs live
//  G6    production       connectors.flisk.si refuses a thor call without a token with 401 (one polite request)
//  G7    prod authed      a signed app call to production answers the stores; NOT RUN: it needs a Thor admin grant on the gate's app account
//  G8    in chat          chat answers a Thor question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { existsSync, readFileSync } from 'node:fs';
import { CATALOG } from '../src/catalog.generated.js';
import { createCatalog } from '../src/catalog.js';
import { appAuth, harness } from '../test/support.js';
import { stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, level, inChatLevel, report, ok, descriptor, catalog } from './lib.mjs';

const NAME = 'thor';
const CAPABILITIES = ['admin_query', 'discover_store', 'projects_list', 'schema_describe'];
const readBody = { connector: NAME, action: 'projects_list', args: {} };
const NO_GRANT =
  'no Thor admin grant: the merchant must approve on auth.thorcommerce.io (login-brokered OAuth), and the access token lives in the vault; this gate has no such grant and no Thor token is set in the environment';

// G0. Same checks as lib.mjs catalogLevel (exact ids, generated catalog, every id named in the adapter, read access), but the adapter check
// also accepts an object-map key (`projects_list: 'list_projects'` in PASS_THROUGH), the style this adapter uses for its two pass-through reads.
// lib.mjs only looks for the quoted form, so it would report those two branches missing although they are there. Still strict: each id must appear.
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
  ok(desc.capabilities.every((c) => c.access === 'read'), `a non-read capability is listed: ${desc.capabilities.map((c) => `${c.id}:${c.access}`).join(' ')}`);
  return { note: `${ids.length} capabilities, all read (${ids.join(', ')})` };
});

// G1. The connector's own unit tests (the stubbed MCP server). The thor-storefront and thor-commerce files belong to other connectors.
await stubTestsLevel(['test/adapters/thor.test.js']);

// G2/G3: one level. It needs a real Thor admin grant (an OAuth grant brokered by login, not a key this gate can hold), so without one it is
// NOT RUN, never a pass. When a grant exists, the live checks go here: G2 the MCP answers in the shape the adapter parses, G3 call() from
// src/adapters/thor.js with the real fetch, checking real stores, price channels and currencies, plus 3+ bad inputs answering 400.
await level('G2/G3', 'live upstream: contract and adapter answers', async () => ({ notRun: `${NO_GRANT}: the live contract and the adapter answers cannot run` }));

// G4a
await gatewayAuthLevel(readBody);

// G4b: no write or spend capability, so this is NOT RUN by itself.
await approvalLevel(NAME, {});

// G4c: admin_query is read-only. A mutation or subscription document must be refused 400 by the gateway before the adapter or the upstream runs.
await level('G4c', 'admin_query refuses mutations before any upstream call', async () => {
  let upstream = 0;
  const h = harness({
    catalog: catalog(),
    fetch: async () => {
      upstream += 1;
      return new Response('{}', { status: 200 });
    },
  });
  const read = await appAuth(['read']);
  const ip = { 'cf-connecting-ip': '198.51.100.42' };
  const refused = [
    { project: 'acme-shop', query: 'mutation { productCreate(input: {}) { id } }' },
    { project: 'acme-shop', query: 'subscription { orders { id } }' },
    { project: 'acme-shop', query: 'query Q { stores { nodes { id } } } MUTATION M { productDelete(id: "1") { id } }' },
    { project: 'acme-shop', query: 'query { stores { nodes { id } } }', operation: 'mutation' },
  ];
  for (const args of refused) {
    const res = await h.post('/api/call', { connector: NAME, action: 'admin_query', args }, { auth: read, headers: ip });
    const text = await res.text();
    ok(res.status === 400 && /mutation_refused/.test(text), `a ${/subscription/.test(args.query) ? 'subscription' : 'mutation'} document answered ${res.status} ${text.slice(0, 80)}, wanted 400 mutation_refused`);
  }
  ok(upstream === 0, `${upstream} upstream calls were made for refused mutations`);
  // The check must not be so wide that a plain read is refused as a mutation. With no Thor grant the read then stops at the connection check.
  const plain = await h.post('/api/call', { connector: NAME, action: 'admin_query', args: { project: 'acme-shop', query: 'query { stores { nodes { id } } }' } }, { auth: read, headers: ip });
  ok(!/mutation_refused/.test(await plain.text()), 'a plain read query was refused as a mutation');
  return { note: `${refused.length} mutation or subscription documents refused 400 mutation_refused; zero upstream calls; a plain read is not refused as a mutation` };
});

// G5: the canary wraps call() around the live G3 checks. With no live G3 there is nothing for it to catch.
await level('G5', 'canary: a broken adapter fails the gates', async () => ({ notRun: 'it needs G3 to run live: no Thor admin grant (see G2/G3)' }));

// G6
await productionLevel(readBody);

// G7: a signed call to production answers the stores only for an account whose Thor admin grant is approved. Without the grant the signed
// call is refused as not connected, so a check here would fail for the wrong reason: the level is NOT RUN instead.
await level('G7', 'production with a signed app token', async () => ({ notRun: `${NO_GRANT}; the signed call needs that grant as well as GATE_APP_TOKEN` }));

// G8
await inChatLevel();

report(NAME);
