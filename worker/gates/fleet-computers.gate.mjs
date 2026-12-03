// Release gates for ONE connector: fleet-computers (the user's sandbox computers on fleet.flisk.si). Run from worker/: bun gates/fleet-computers.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. A level that cannot run is never counted as green, and the exit code is
// non-zero when any level FAILED. Spend and write actions (pod_create, pod_run, pod_write_file, pod_share, pod_stop) are never called live.
//
//  G0 catalog       fleet-computers.json lists exactly the nine capabilities the adapter names
//  G1 stub tests    the connector's own unit tests (test/adapters/fleet-computers*.test.js) ran and pass
//  G2/G3 live       NOT RUN: the fleet platform key (FLEET_SERVICE_SECRET) is not available, so fleet.flisk.si cannot be called
//  G4a gateway      the real gateway refuses bad callers (no, garbage, tampered token; unknown action) before any upstream call
//  G4b approval     every write and spend action is refused for a read token (403) and parked for a person (202) with zero upstream calls
//  G5 canary        NOT RUN: it needs a live G3 answer to sabotage, and G3 does not run
//  G6 production    connectors.flisk.si answers a call without a token with 401 (one polite request)
//  G7 prod authed  a signed read call to production answers 200 (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat       chat uses the connector end to end (CONNECTORS_GATEWAY is off in chat today: NOT RUN)
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, productionAuthedLevel, inChatLevel, level, report, ok } from './lib.mjs';

const NAME = 'fleet-computers';

const EXPECTED_IDS = [
  'pod_create',
  'pod_run',
  'pod_write_file',
  'pod_read_file',
  'pod_share',
  'pod_stop',
  'pod_list',
  'connections',
  'providers',
];

// The connector's own unit tests (stubbed fetch). test paths are relative to worker/.
const STUB_TEST_FILES = [
  'test/adapters/fleet-computers.test.js',
  'test/adapters/fleet-computers-approval.test.js',
  'test/adapters/fleet-computers-approval-gateway.test.js',
  'test/adapters/fleet-computers-gateway.test.js',
  'test/adapters/fleet-computers-ledger-owner.test.js',
  'test/adapters/fleet-computers-public.test.js',
];

// A valid read call for the gateway checks: no upstream is reached before the token is checked.
const READ_BODY = { connector: NAME, action: 'pod_list', args: {} };

// Valid example args for every write or spend action. The gate never runs these live; the gateway parks them for a person.
const APPROVAL_CALLS = {
  pod_create: { cpu: 2, ram: 4 },
  pod_run: { id: 'gate-pod-example', command: 'echo gate' },
  pod_write_file: { id: 'gate-pod-example', path: 'gate.txt', content: 'gate' },
  pod_share: { id: 'gate-pod-example', port: 3000 },
  pod_stop: { id: 'gate-pod-example' },
};

// G0
await catalogLevel(NAME, EXPECTED_IDS);

// G1
await stubTestsLevel(STUB_TEST_FILES);

// G2/G3: the live upstream (fleet.flisk.si) needs the fleet platform key, which this gate run does not have. Not run, not green.
await level('G2/G3', 'fleet live answers and adapter against the live fleet', async () => ({
  notRun: 'the fleet platform key (FLEET_SERVICE_SECRET) is not available in this gate run, so the live fleet.flisk.si calls cannot be made',
}));

// G4a
await gatewayAuthLevel(READ_BODY);

// G4b
await approvalLevel(NAME, APPROVAL_CALLS);

// G5: a canary needs a live answer to sabotage; with G2/G3 not run there is nothing to prove here.
await level('G5', 'canary: a broken adapter fails the live checks', async () => ({
  notRun: 'G2/G3 do not run live, so there is no live answer to sabotage for the canary',
}));

// G6
await productionLevel(READ_BODY);

// G7: a signed read call to production. The check is strict: 200 and a JSON body, never a token or secret in it.
await productionAuthedLevel(
  { connector: NAME, action: 'connections', args: {} },
  (status, text) => {
    ok(status === 200, `production answered ${status} to a signed connections call, wanted 200`);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('production connections answer is not JSON');
    }
    ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'production connections answer is not an object');
    ok(!/fleet-secret|FLEET_SERVICE_SECRET|Bearer /.test(text), 'a secret value is in the production response body');
  },
  'the fleet platform key is also needed for the upstream',
);

// G8
await inChatLevel();

report(NAME);
