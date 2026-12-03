// Release gates for ONE connector: google-maps (Google Places API, a platform connector). Run from worker/: bun gates/google-maps.gate.mjs
// Same shape as gates/weather.gate.mjs and gates/maps.gate.mjs: PASS, FAIL or NOT RUN per level, NOT RUN is never green, exit 1 on any FAIL.
// Both capabilities are spend (Google bills the API key's owner), so no live call is made here: nothing is spent by this gate.
// There is no worker/src/adapters/google-maps.js, so the gateway answers every action 501 not_wired. The levels below check that.
//
//  G0 catalog       google-maps.json lists places_search and place_get, both spend
//  G1 stub tests    the google-maps unit tests (test/connections.test.js) ran (more than zero) and pass
//  G2 upstream      NOT RUN: needs the platform GOOGLE_MAPS key (not available) and an adapter (none yet)
//  G3 adapter live  NOT RUN: needs the platform GOOGLE_MAPS key (not available) and an adapter (none yet)
//  G4a gateway      no token, garbage token, tampered token and an unknown action are refused before any upstream call
//  G4b approval     a read token gets 403 on each spend action; a spend token must get a 202 pending row, zero upstream calls
//  G5 canary        NOT RUN: only when G3 runs live
//  G6 production    connectors.flisk.si refuses a call without a token with 401
//  G7 prod authed  NOT RUN without GATE_APP_TOKEN; with one, a read-scope token must be refused a spend action (403 scope)
//  G8 in chat      chat answers a google-maps question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, productionAuthedLevel, inChatLevel, level, report } from './lib.mjs';

const NAME = 'google-maps';
const IDS = ['places_search', 'place_get'];

// A valid spend call body for the gateway (the action is spend, so no token from this gate is ever a read token for it).
const searchBody = { connector: NAME, action: 'places_search', args: { textQuery: 'pharmacy Ljubljana', fieldMask: 'places.displayName' } };
const getBody = { connector: NAME, action: 'place_get', args: { id: 'ChIJN1t_tDeuEmsRUsoyG83frY4', fieldMask: 'displayName' } };

const KEY_NOT_RUN = 'needs the platform GOOGLE_MAPS key (not available here) and a worker/src/adapters/google-maps.js adapter (none exists: the gateway answers 501 not_wired)';

// G0
await catalogLevel(NAME, IDS);

// G1
await stubTestsLevel(['test/connections.test.js']);

// G2 / G3: live upstream levels. Not possible without the key and an adapter, so each is NOT RUN with the exact reason.
await level('G2', 'upstream contract', async () => ({ notRun: `G2 ${KEY_NOT_RUN}` }));
await level('G3', 'adapter against the live upstream', async () => ({ notRun: `G3 ${KEY_NOT_RUN}` }));

// G4a: body is a spend call; every refusal happens before any upstream call.
await gatewayAuthLevel(searchBody);

// G4b: each spend action: read token 403, spend token 202 pending, zero upstream calls.
await approvalLevel(NAME, {
  places_search: { textQuery: 'pharmacy Ljubljana', fieldMask: 'places.displayName' },
  place_get: { id: 'ChIJN1t_tDeuEmsRUsoyG83frY4', fieldMask: 'displayName' },
});

// G5: canary only when G3 runs live; it does not here.
await level('G5', 'canary: a broken adapter fails the gates', async () => ({ notRun: 'only when G3 runs live: G3 is NOT RUN (no GOOGLE_MAPS key, no adapter)' }));

// G6: one polite request, no token, no spend.
await productionLevel(searchBody);

// G7: with GATE_APP_TOKEN (a read-scope token) a spend action must be refused by scope, never run.
await productionAuthedLevel(searchBody, (status, text) => {
  if (status === 200 || status === 202) throw new Error(`production answered ${status} to a spend action with a read-scope token: a spend ran without approval`);
  if (status !== 403 || !/scope/.test(text)) throw new Error(`production answered ${status} to a spend action with a read-scope token, wanted 403 scope`);
}, 'the check refuses a spend action on a read token; it does not prove an answer from Google');

// G8
await inChatLevel();

report(NAME);
