// Release gates for ONE connector: host (host.flisk.si, a platform connector with host-key auth). Run from worker/: bun gates/host.gate.mjs
// Same shape as gates/weather.gate.mjs and gates/maps.gate.mjs, built on gates/lib.mjs: PASS, FAIL or NOT RUN per level, NOT RUN is never
// green, exit 1 when any level FAILED.
//
//  G0    catalog           host.json lists exactly providers_list, hosts_list, host_start, host_get, host_stop
//  G1    stub tests        the host adapter's unit tests ran (more than zero) and pass
//  G2/G3 live upstream     NOT RUN: the host platform key is not in this environment, and there is no host adapter to call
//  G4a   gateway refusals  no, garbage and tampered token 401, unknown action 404, zero upstream calls
//  G4b   approvals         a read token gets 403 for host_start and host_stop; a spend or write token gets 202 pending (zero upstream calls)
//  G6    production        connectors.flisk.si refuses a host call without a token with 401 (one polite request)
//  G7    prod authed       a signed app call to production lists hosts (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8    in chat           chat answers a host question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
// G5 (canary) is only required when G2/G3 run live, so it is not in this file.
//
// host_start is spend and host_stop is write: the gate never calls either live, only through the approval check (G4b) with a stub upstream.
import {
  catalogLevel,
  stubTestsLevel,
  gatewayAuthLevel,
  approvalLevel,
  productionLevel,
  productionAuthedLevel,
  inChatLevel,
  level,
  ok,
  report,
} from './lib.mjs';

const NAME = 'host';
const READ_BODY = { connector: NAME, action: 'hosts_list', args: {} };
const EXAMPLE_ARGS = {
  host_start: { provider: 'example-provider' },
  host_stop: { id: 'example-host-id' },
};

// G0
await catalogLevel(NAME, ['providers_list', 'hosts_list', 'host_start', 'host_get', 'host_stop']);

// G1: the connector's own unit tests (worker/test/adapters/host.test.js by convention). None exists yet, so zero tests ran.
await stubTestsLevel(['test/adapters/host.test.js']);

// G2/G3: the live upstream needs the host platform key, which is not in this environment; there is no host adapter to call either.
await level('G2/G3', 'live upstream contract and adapter', async () => ({
  notRun: 'the host platform key (host-key auth for host.flisk.si) is not in this environment, and worker/src/adapters has no host.js to call; host_start and host_stop are never called live',
}));

// G4a
await gatewayAuthLevel(READ_BODY);

// G4b
await approvalLevel(NAME, EXAMPLE_ARGS);

// G6
await productionLevel(READ_BODY);

// G7
await productionAuthedLevel(
  READ_BODY,
  async (status, text) => {
    ok(status === 200, `production answered ${status} to hosts_list, wanted 200 with the host list`);
    ok(!/not_wired/.test(text), 'production answered not_wired: the host connector has no adapter yet');
  },
  'worker/src/adapters has no host.js, so the gateway answers 501 not_wired for every host action',
);

// G8
await inChatLevel();

report(NAME);
