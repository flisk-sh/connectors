// Release gates for ONE connector: google-drive (kind oauth, ADR 0103). Run from worker/: bun gates/google-drive.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. NOT RUN is never green; the exit code is non-zero when any level FAILED.
// The connector is off by default: every call answers 503 unavailable until GDRIVE_ENABLED is 'true' in the Worker env, and the
// Google provider app is not registered yet. So the live Drive levels (G2, G3, G5) are NOT RUN: there is no Google OAuth grant here.
//
//  G0  catalog        google-drive.json lists search_files, open_file and open_drive, and the adapter has a branch for each
//  G1  stub tests     the google-drive unit tests ran (more than zero) and pass
//  G2  upstream       NOT RUN: needs a Google OAuth grant (GATE_GDRIVE_TOKEN) to read the Drive v3 files list shape
//  G3  adapter live   NOT RUN: same missing grant; the adapter is never called against Google from here
//  G3b off = 503      with GDRIVE_ENABLED off, search_files and open_file answer 503 unavailable and make zero upstream calls
//  G4a gateway        the real gateway refuses no, garbage and tampered tokens (401) and an unknown action (404) before any upstream call
//  G4b approval       NOT RUN by itself: the connector has no write or spend action
//  G5  canary         NOT RUN: only runs when G3 runs live
//  G6  production     connectors.flisk.si refuses a Drive call without a token with 401 (one polite request)
//  G7  prod authed    a signed app call to production answers 503 unavailable (flag off) or a Drive answer (needs GATE_APP_TOKEN)
//  G8  in chat        chat answers a Drive question through the gateway (CONNECTORS_GATEWAY is off today: NOT RUN)
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, productionAuthedLevel, inChatLevel, report, level, ok, catalog } from './lib.mjs';
import { ENV, appAuth, harness } from '../test/support.js';

const EXPECTED = ['open_drive', 'open_file', 'search_files'];
const BODY = { connector: 'google-drive', action: 'search_files', args: { query: 'budget' } };
const LIVE_MISSING =
  'no Google OAuth grant: GATE_GDRIVE_TOKEN is not set (it needs a drive.metadata.readonly access token of a test account), and GDRIVE_ENABLED is off in the Worker env (default off; the Google provider app is not registered yet)';

// The live Drive checks need a real grant and GDRIVE_ENABLED on. Neither is available to this gate, so they are NOT RUN, never PASS.
const liveNotRun = () =>
  process.env.GATE_GDRIVE_TOKEN
    ? { notRun: 'GATE_GDRIVE_TOKEN is set, but the live Drive checks are not written yet, and GDRIVE_ENABLED is off so the connector answers 503 before any upstream call' }
    : { notRun: LIVE_MISSING };

// ---- G0
await catalogLevel('google-drive', EXPECTED);

// ---- G1
await stubTestsLevel([
  'test/adapters/google-drive.test.js',
  'test/google-drive-connect-gate.test.js',
  'test/google-drive-disabled-no-grant.test.js',
  'test/google-drive-untrusted-text.test.js',
  'test/google-drive-weblink.test.js',
  'test/open-drive-no-token.test.js',
]);

// ---- G2 and G3 (live, not possible here)
await level('G2', 'upstream contract (Drive v3 files list shape)', async () => liveNotRun());
await level('G3', 'adapter against the live upstream', async () => liveNotRun());

// ---- G3b: the default (flag off) answers 503 unavailable, with no upstream call and no grant needed
await level('G3b', 'GDRIVE_ENABLED off answers 503 unavailable, zero upstream calls', async () => {
  let upstream = 0;
  const h = harness({
    catalog: catalog(),
    fetch: async () => {
      upstream += 1;
      return new Response('{}', { status: 200 });
    },
  });
  const read = await appAuth(['read']);
  const ip = { 'cf-connecting-ip': '198.51.100.50' };
  const calls = [BODY, { connector: 'google-drive', action: 'open_file', args: { name: 'Budget' } }];
  for (const body of calls) {
    const res = await h.post('/api/call', body, { auth: read, headers: ip, env: ENV });
    ok(res.status === 503, `${body.action} with GDRIVE_ENABLED off answered ${res.status}, wanted 503`);
    const j = await res.json();
    ok(j.error === 'unavailable', `${body.action} with GDRIVE_ENABLED off answered error ${j.error}, wanted unavailable`);
  }
  ok(upstream === 0, `${upstream} upstream calls were made while the flag is off`);
  return { note: 'search_files and open_file answer 503 unavailable, zero upstream calls' };
});

// ---- G4a
await gatewayAuthLevel(BODY);

// ---- G4b (no write or spend capability, so this reports NOT RUN by itself)
await approvalLevel('google-drive', {});

// ---- G5 canary: only when G3 runs live; G3 is NOT RUN here
await level('G5', 'canary: a broken adapter fails the gates', async () => liveNotRun());

// ---- G6
await productionLevel(BODY);

// ---- G7: with a signed app token, production answers 503 unavailable while the flag is off (or a Drive answer when it is on)
await productionAuthedLevel(
  BODY,
  async (status, text) => {
    if (status === 503) {
      ok(/"unavailable"/.test(text), 'production 503 without the unavailable error');
      return;
    }
    if (status === 409) {
      ok(/"not_connected"/.test(text), 'production 409 without the not_connected error');
      return;
    }
    if (status === 200) {
      const j = JSON.parse(text);
      ok(j && Array.isArray(j.result?.data?.files), 'production 200 without a files list');
      return;
    }
    throw new Error(`production answered ${status} to an authed Drive search, wanted 503 unavailable, 409 not_connected or a files list`);
  },
  'this proves the GDRIVE_ENABLED state of production',
);

// ---- G8
await inChatLevel();

report('google-drive');
