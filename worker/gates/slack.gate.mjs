// Release gates for ONE connector: slack (kind oauth, ADR 0105, the user's own Slack account). Run from worker/: bun gates/slack.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. NOT RUN is never green; the exit code is non-zero when any level FAILED.
// The connector is off by default: every call answers 503 unavailable until SLACK_ENABLED is 'true' in the Worker env, and the Slack
// provider app is not registered yet (connectors/slack.json). So the live Slack levels (G2, G3, G5) are NOT RUN: there is no Slack OAuth
// grant (a user token, xoxp-) to call slack.com with, and no write or spend is ever sent live from here.
//
//  G0  catalog        slack.json lists search_messages, list_channels and post_message, and the adapter has a branch for each
//  G1  stub tests     the slack unit tests ran (more than zero) and pass
//  G2  upstream       NOT RUN: needs a Slack OAuth grant (GATE_SLACK_TOKEN, a user token) and SLACK_ENABLED on, to read the Web API shapes
//  G3  adapter live   NOT RUN: same missing grant; the adapter is never called against Slack from here
//  G3b off = 503      with SLACK_ENABLED off, every action (reads and the write) answers 503 unavailable and makes zero upstream calls
//  G4a gateway        the real gateway refuses no, garbage and tampered tokens (401) and an unknown action (404) before any upstream call
//  G4b approval       a read-only token gets 403 for post_message; a write token gets 202 pending (or 503 while Slack is off); zero upstream calls
//  G5  canary         NOT RUN: only runs when G3 runs live
//  G6  production     connectors.flisk.si refuses a Slack call without a token with 401 (one polite request)
//  G7  prod authed    a signed app call to production answers 503 unavailable (flag off), 409 not_connected, or a channel list (needs GATE_APP_TOKEN)
//  G8  in chat        chat answers a Slack question through the gateway (CONNECTORS_GATEWAY is off today: NOT RUN)
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, productionAuthedLevel, inChatLevel, report, level, ok, catalog } from './lib.mjs';
import { ENV, appAuth, harness } from '../test/support.js';

const NAME = 'slack';
const EXPECTED = ['list_channels', 'post_message', 'search_messages'];
const READ_BODY = { connector: NAME, action: 'search_messages', args: { query: 'deploy' } };
const POST_ARGS = { channel: '#ops', text: 'gate check: not sent' };
const LIVE_MISSING =
  'no Slack OAuth grant: GATE_SLACK_TOKEN is not set (it needs a user token, xoxp-, of a test Slack account), and SLACK_ENABLED is off in the Worker env (default off; the Slack provider app is not registered yet, connectors/slack.json)';

// The live Slack checks need a real user grant and SLACK_ENABLED on. Neither is available to this gate, so they are NOT RUN, never PASS.
const liveNotRun = () =>
  process.env.GATE_SLACK_TOKEN
    ? { notRun: 'GATE_SLACK_TOKEN is set, but the live Slack checks are not written yet, and SLACK_ENABLED is off so the connector answers 503 before any upstream call' }
    : { notRun: LIVE_MISSING };

// ---- G0
await catalogLevel(NAME, EXPECTED);

// ---- G1
await stubTestsLevel(['test/adapters/slack.test.js', 'test/slack-connect-gate.test.js', 'test/slack-hidden-text.test.js']);

// ---- G2 and G3 (live, not possible here)
await level('G2', 'upstream contract (Slack Web API answer shapes)', async () => liveNotRun());
await level('G3', 'adapter against the live upstream', async () => liveNotRun());

// ---- G3b: the default (flag off) answers 503 unavailable for every action, with no upstream call and no grant needed
await level('G3b', 'SLACK_ENABLED off answers 503 unavailable, zero upstream calls', async () => {
  let upstream = 0;
  const h = harness({
    catalog: catalog(),
    fetch: async () => {
      upstream += 1;
      return new Response('{}', { status: 200 });
    },
  });
  const read = await appAuth(['read']);
  // The write needs a write-scope token: a read token is refused 403 on scope before the enablement check, which is correct.
  const write = await appAuth(['read', 'write']);
  const ip = { 'cf-connecting-ip': '198.51.100.60' };
  const calls = [
    [READ_BODY, read],
    [{ connector: NAME, action: 'list_channels', args: {} }, read],
    [{ connector: NAME, action: 'post_message', args: POST_ARGS }, write],
  ];
  for (const [body, auth] of calls) {
    const res = await h.post('/api/call', body, { auth, headers: ip, env: ENV });
    ok(res.status === 503, `${body.action} with SLACK_ENABLED off answered ${res.status}, wanted 503`);
    const j = await res.json();
    ok(j.error === 'unavailable', `${body.action} with SLACK_ENABLED off answered error ${j.error}, wanted unavailable`);
  }
  ok(upstream === 0, `${upstream} upstream calls were made while the flag is off`);
  return { note: 'search_messages, list_channels and post_message answer 503 unavailable, zero upstream calls' };
});

// ---- G4a
await gatewayAuthLevel(READ_BODY);

// ---- G4b: the write (post_message) is refused for a read token and parked (or 503 while off) for a write token, never sent upstream
await approvalLevel(NAME, { post_message: POST_ARGS });

// ---- G5 canary: only when G3 runs live; G3 is NOT RUN here
await level('G5', 'canary: a broken adapter fails the gates', async () => liveNotRun());

// ---- G6
await productionLevel(READ_BODY);

// ---- G7: with a signed app token, production answers 503 unavailable while the flag is off (a channel list when it is on)
await productionAuthedLevel(
  READ_BODY,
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
      ok(j && Array.isArray(j.result?.data?.messages), 'production 200 without a messages list');
      return;
    }
    throw new Error(`production answered ${status} to an authed Slack search, wanted 503 unavailable, 409 not_connected or a messages list`);
  },
  'this proves the SLACK_ENABLED state of production',
);

// ---- G8
await inChatLevel();

report(NAME);
