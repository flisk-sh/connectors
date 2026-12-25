// Release gates for ONE connector: github (kind oauth, ADR 0102 and 0160, the user's own GitHub account). Run from worker/: bun gates/github.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. NOT RUN is never green; a FAIL exits 1.
//
//  G0 catalog       github.json lists its eight actions, the adapter has a branch for each
//  G1 stub tests    the github adapter unit tests ran (more than zero) and pass
//  G2 live answers  NOT RUN: no user GitHub OAuth grant exists yet (the GitHub App of ADR 0160 is not registered).
//                   When a grant exists: G2 checks the real api.github.com answers still parse as the adapter expects, and G3 checks
//                   the adapter's answers against the live upstream (known facts, consistency), plus 3+ bad inputs answer 400.
//  G4a gateway      the real gateway refuses no token, a garbage token and a tampered token (401), an unknown action (404), zero upstream calls
//  G4b approval     save_change: a read token gets 403, and a write token never reaches GitHub before a person's yes
//  G6 production    connectors.flisk.si refuses a github call without a token with 401 (one polite request)
//  G7 prod authed  a signed app call to production answers the user's pull request lists (needs GATE_APP_TOKEN and a user who
//                   signed in to GitHub on connectors; NOT RUN otherwise; a 409 not_connected is NOT RUN too, never green)
//  G8 in chat      chat answers a GitHub question through the gateway (CONNECTORS_GATEWAY is off in chat: NOT RUN)
//
// There is no G5 canary here: it only proves something when the live G3 runs, and G3 is NOT RUN until a grant exists.
// git_credential (returnsSecret) is internal only and is never exposed by the gateway; no gate calls it.
import { catalogLevel, stubTestsLevel, gatewayAuthLevel, approvalLevel, productionLevel, level, inChatLevel, report, ok } from './lib.mjs';

const NAME = 'github';
const IDS = ['my_pull_requests', 'get_pull_request', 'get_issue', 'find_item_repo', 'list_files', 'read_file', 'save_change', 'git_credential'];
const READ_BODY = { connector: NAME, action: 'my_pull_requests', args: {} };

// ---- G0
await catalogLevel(NAME, IDS);

// ---- G1
await stubTestsLevel(['test/adapters/github.test.js', 'test/github-code.test.js']);

// ---- G2 + G3 (live): needs a user's GitHub OAuth grant, which does not exist yet. One level, honestly NOT RUN.
await level('G2', 'live GitHub answers (contract and adapter)', async () => ({
  notRun: 'no user GitHub OAuth grant to call api.github.com with: the GitHub App of ADR 0160 is not registered yet (the owner does that), so no user can sign in and no token exists',
}));

// ---- G4a
await gatewayAuthLevel(READ_BODY);

// ---- G4b: save_change (ADR 0161) is the only write.
await approvalLevel(NAME, {
  save_change: { repo: 'octocat/hello', branch: 'flisk/gate', base: '0'.repeat(40), title: 'Gate', files: [{ path: 'gate.txt', content: 'gate\n' }] },
});

// ---- G6
await productionLevel(READ_BODY);

// ---- G7: a signed app call to production. productionAuthedLevel cannot say "not proven" for a 409, so this level does it itself:
// a 409 not_connected means the token's user has no GitHub grant on production, which is a NOT RUN, not a FAIL and not a PASS.
await level('G7', 'production with a signed app token', async () => {
  const token = process.env.GATE_APP_TOKEN;
  if (!token) return { notRun: 'set GATE_APP_TOKEN to a fresh read-scope fa1 app token (never commit it), and sign in to GitHub on connectors for that user' };
  const res = await fetch('https://connectors.flisk.si/api/call', {
    method: 'POST',
    headers: { 'user-agent': 'connector-gate/1', 'content-type': 'application/json', authorization: `App ${token}` },
    body: JSON.stringify(READ_BODY),
  });
  if (res.status === 429) return { notRun: 'production answered a Cloudflare 429 (rate limit): try again later' };
  const text = await res.text();
  if (res.status === 409) return { notRun: `production answered 409 (${text.slice(0, 80).replace(/\s+/g, ' ')}): no GitHub grant for this token's user, so there is no answer to check` };
  ok(res.status === 200, `production answered ${res.status}, wanted 200`);
  ok(text.includes('"authored"') && text.includes('"reviewRequested"'), 'production answer has no authored and reviewRequested lists');
  return { note: '200 with the authored and reviewRequested pull request lists' };
});

// ---- G8
await inChatLevel();

report(NAME);
