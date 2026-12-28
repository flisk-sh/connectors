// Release gates for ONE connector: ethics (ADR 0174). Run from worker/: bun gates/ethics.gate.mjs
// PASS, FAIL or NOT RUN per level, NOT RUN is never green, exit 1 when any level FAILED. There is no upstream: the list is part of the Worker.
//
//  G0 catalog        ethics.json lists exactly check and rules, both read
//  G1 stub tests     the adapter tests ran and pass
//  G2 contract       not applicable: no upstream (NOT RUN by design)
//  G3 answers        known places get the right answer through the real gateway
//  G4a gateway       no, garbage and tampered tokens are 401, an unknown action is 404
//  G5 canary         a check that trusts everything FAILS G3
//  G6 production     the call without a token is 401, and the public list is the one in this repository
//  G7 prod authed    a signed app call to production answers (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat        NOT RUN: chat does not call the gateway yet
import { readFileSync } from 'node:fs';
import { RULES_URL } from '../../client/ethics.js';
import { appAuth, harness } from '../test/support.js';
import { catalog, catalogLevel, gatewayAuthLevel, inChatLevel, level, ok, productionAuthedLevel, productionLevel, report, stubTestsLevel } from './lib.mjs';

const KNOWN = {
  'https://developer.mozilla.org/en-US/': 'trusted',
  'https://en.wikipedia.org/wiki/Bled': 'trusted',
  'github:flisk-sh/ship': 'trusted',
  'https://github.com/': 'unknown',
  'https://a-site-that-nobody-added.example/': 'unknown',
  'https://pages.flisk.si/somebody': 'unknown',
};
const BODY = { connector: 'ethics', action: 'check', args: { places: Object.keys(KNOWN) } };
function checkAnswers(data) {
  ok(data?.answers?.length === Object.keys(KNOWN).length, `${data?.answers?.length} answers`);
  for (const { place, answer } of data.answers) ok(answer === KNOWN[place], `${place} is ${answer}, wanted ${KNOWN[place]}`);
}

await catalogLevel('ethics', ['check', 'rules']);
await stubTestsLevel(['test/adapters/ethics.test.js']);
await level('G2', 'upstream contract', async () => ({ notRun: 'no upstream: the list is part of the Worker' }));
await level('G3', 'answers through the gateway', async () => {
  const res = await harness({ catalog: catalog() }).post('/api/call', BODY, { auth: await appAuth(['read']) });
  ok(res.status === 200, `the gateway answered ${res.status}`);
  checkAnswers((await res.json()).result.data);
  return { note: `${Object.keys(KNOWN).length} places` };
});
await gatewayAuthLevel(BODY);
await level('G5', 'canary: a check that trusts everything', async () => {
  let caught = false;
  try { checkAnswers({ answers: Object.keys(KNOWN).map((place) => ({ place, answer: 'trusted' })) }); } catch { caught = true; }
  ok(caught, 'a check that trusts everything passed G3');
});
await productionLevel(BODY);
await level('G6', 'production serves this list', async () => {
  const res = await fetch(RULES_URL, { headers: { 'user-agent': 'connector-gate/1' } });
  if (res.status === 429) return { notRun: 'production answered a Cloudflare 429 (rate limit): try again later' };
  ok(res.status === 200, `the list answered ${res.status}`);
  ok(JSON.stringify(await res.json()) === JSON.stringify(JSON.parse(readFileSync(new URL('../../ethics/rules.json', import.meta.url), 'utf8'))), 'production has another list (not deployed yet?)');
});
await productionAuthedLevel(BODY, (status, text) => { ok(status === 200, `production answered ${status}`); checkAnswers(JSON.parse(text).result.data); });
await inChatLevel();
report('ethics');
