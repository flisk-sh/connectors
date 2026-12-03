// Release gates for ONE connector: linear (api.linear.app GraphQL, ADR 0101). Run from worker/: bun gates/linear.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. A level that cannot run is never counted as green, and the exit code is
// non-zero when any level FAILED. The live levels need a stored Linear OAuth grant, which this gate does not have: they are NOT RUN.
// Nothing here calls a write or spend action against a live upstream: the approval level uses an offline stub.
//
//  G0 catalog       linear.json lists exactly the five capabilities the adapter handles (two reads, three writes)
//  G1 stub tests    the linear unit and gateway tests ran (more than zero) and pass
//  G2 live upstream NOT RUN: no Linear grant for the gate user (the live contract and adapter checks need one)
//  G4a gateway      the real gateway refuses no, garbage, tampered and unknown-action calls before any upstream call
//  G4b approval     with a seeded Linear grant, each write parks as 202 (read token 403); no mutation reaches the upstream first
//  G6 production    connectors.flisk.si refuses a linear call without a token with 401
//  G7 prod authed   a signed app read to production returns the untrusted Linear wrap (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat       chat answers a Linear question through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, productionLevel, productionAuthedLevel, inChatLevel, level, ok, descriptor, catalog, report } from './lib.mjs';
import { saveGrant } from '../src/vault.js';
import { NOW, ENV, appAuth, harness } from '../test/support.js';

const EXPECTED = ['close_issue', 'create_issue', 'assign_issue', 'get_issue', 'list_my_issues'];
const LINEAR_API = 'https://api.linear.app/graphql';
// A fake grant for the offline approval level. It is never sent anywhere: the stub upstream below answers every call.
const GRANT = { access: 'linear-gate-access-token', refresh: 'linear-gate-refresh-token', expires: NOW + 3600 };
const READ_BODY = { connector: 'linear', action: 'list_my_issues', args: {} };

// G0
await catalogLevel('linear', EXPECTED);

// G1: the linear adapter tests, the gateway tests and the create-issue refusal test.
await stubTestsLevel(['test/adapters/linear.test.js', 'test/adapters/linear-gateway.test.js', 'test/create-issue-refused.test.js']);

// G2: live upstream contract and adapter answers. Needs a stored Linear OAuth grant, which this gate does not have.
await level('G2', 'live upstream: contract and adapter answers', async () => ({
  notRun: 'the Linear OAuth grant for the gate user is missing: no stored Linear access token is available here, and the connectors redirect is not registered on the Linear OAuth app yet',
}));

// G4a: the real gateway refuses bad callers before any upstream call.
await gatewayAuthLevel(READ_BODY);

// G4b: a seeded Linear grant makes each write park as 202 (the person still has to approve it). The read token is refused 403.
// Unlike the shared approvalLevel, this level seeds the grant and answers the adapter's pre-checks (the team, the issue, the person),
// so a write parks. A mutation reaching the upstream before approval is a FAIL; the pre-check reads are allowed.
const WRITE_ARGS = {
  create_issue: { title: 'gate check: safe to ignore', team: 'ENG' },
  close_issue: { key: 'ENG-12' },
  assign_issue: { key: 'ENG-12', to: 'me' },
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// Answers only the reads the write pre-checks make. Any mutation is recorded and refused with 500.
function linearStub(log) {
  const answers = {
    LinearTeams: { data: { teams: { nodes: [{ id: 't1', key: 'ENG', name: 'Eng' }] } } },
    IssueForUpdate: {
      data: {
        issue: {
          id: 'i1', identifier: 'ENG-12', title: 'Fix login', url: 'https://linear.app/x/issue/ENG-12', state: { type: 'started', name: 'In Progress' },
          team: { states: { nodes: [{ id: 's1', name: 'Todo', type: 'unstarted' }, { id: 's2', name: 'Done', type: 'completed' }] } },
        },
      },
    },
    Viewer: { data: { viewer: { id: 'u1', name: 'Anna' } } },
  };
  return async (url, init) => {
    if (String(url) !== LINEAR_API) throw new Error(`unexpected url ${url}`);
    const body = JSON.parse(init.body);
    const m = /^(query|mutation) (\w+)/.exec(body.query);
    const kind = m ? m[1] : 'unknown';
    const op = m ? m[2] : 'unknown';
    log.push({ kind, op });
    if (kind === 'mutation') return json({ errors: [{ message: 'gate: a write reached the upstream before approval' }] }, 500);
    if (!answers[op]) return json({ errors: [{ message: `gate: unexpected read ${op}` }] }, 500);
    return json(answers[op]);
  };
}
await level('G4b', 'writes wait for a person (seeded grant, offline)', async () => {
  const guarded = descriptor('linear').capabilities.filter((c) => c.access === 'write' || c.access === 'spend');
  ok(guarded.length > 0, 'linear has no write capability to check');
  const seen = [];
  for (const cap of guarded) {
    ok(WRITE_ARGS[cap.id], `the gate has no example args for ${cap.id}`);
    const log = [];
    const h = harness({ catalog: catalog(), fetch: linearStub(log) });
    await saveGrant(h.db, ENV, 'alice', 'linear', GRANT, NOW);
    const body = { connector: 'linear', action: cap.id, args: WRITE_ARGS[cap.id] };
    const ip = { 'cf-connecting-ip': '198.51.100.42' };
    const ro = await h.post('/api/call', body, { auth: await appAuth(['read']), headers: ip });
    ok(ro.status === 403, `${cap.id} with a read-only token answered ${ro.status}, wanted 403`);
    const rw = await h.post('/api/call', body, { auth: await appAuth(['read', 'write']), headers: ip });
    ok(rw.status === 202, `${cap.id} with a write token and a seeded grant answered ${rw.status}, wanted 202 pending`);
    const pending = await rw.json();
    ok(pending.pending && pending.pending.action === cap.id, `${cap.id} did not park as a pending ${cap.id}`);
    const mutations = log.filter((c) => c.kind === 'mutation').length;
    ok(mutations === 0, `${cap.id} sent ${mutations} mutation(s) to Linear before approval`);
    seen.push(`${cap.id} 202`);
  }
  return { note: `read token 403; ${seen.join(', ')}; zero mutations before approval` };
});

// G6: production refuses a linear call without a token.
await productionLevel(READ_BODY);

// G7: a signed read-scope app token against production. The answer must be the untrusted wrap of a Linear read.
await productionAuthedLevel(
  READ_BODY,
  (status, text) => {
    ok(status === 200, `production answered ${status}, wanted 200`);
    ok(/"untrusted":\s*true/.test(text) && /"source":\s*"linear"/.test(text), 'production answer is not the untrusted Linear wrap');
  },
  'the app user also needs a Linear grant stored on production, so a 409 means that grant is missing',
);

// G8
await inChatLevel();

report('linear');
