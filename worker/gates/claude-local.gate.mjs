// Release gates for ONE connector: claude-local (a local connector, ADR 0121). Run from worker/: bun gates/claude-local.gate.mjs
// The gateway never calls this connector, so the gateway levels do not apply. What is proven here is the description and that the
// gateway does not list it. The bridge itself is tested in flisk-sh/flisk-inference (services/app/web/tests/ai-bridge.test.ts).
// A level that cannot run is NOT RUN and never counted as green.
//
//  G0 catalog      claude-local.json is a valid local connector with a login block and a coding agent (ADR 0122)
//  G1 stub tests   the worker test that pins "the gateway does not list it" ran and passes
//  G2-G8           NOT RUN: they need a real upstream or the gateway, and this connector has neither
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { problems } from '../../validate.mjs';
import { CATALOG } from '../src/catalog.generated.js';

const results = [];
const level = async (id, title, fn) => {
  try {
    const r = await fn();
    if (r && r.notRun) results.push([id, title, 'NOT RUN', r.notRun]);
    else results.push([id, title, 'PASS', r && r.note ? r.note : '']);
  } catch (e) {
    results.push([id, title, 'FAIL', String(e && e.message ? e.message : e).split('\n')[0].slice(0, 240)]);
  }
};
const ok = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

await level('G0', 'catalog', async () => {
  const desc = JSON.parse(readFileSync(new URL('../../connectors/claude-local.json', import.meta.url), 'utf8'));
  const found = problems('claude-local.json', desc);
  ok(!found.length, found.join('; '));
  ok(desc.kind === 'local' && desc.login.models.length > 0 && desc.agent, 'not a local connector with models and an agent');
  ok(!CATALOG['claude-local'], 'the gateway catalog lists a local connector (run bun run build)');
  return { note: `${desc.capabilities.length} capabilities, ${desc.login.models.length} models, not in the gateway catalog` };
});

await level('G1', 'stub tests', async () => {
  const r = spawnSync(process.execPath, ['test', 'test/local-connector-not-in-gateway.test.js'], { encoding: 'utf8' });
  const out = `${r.stdout}\n${r.stderr}`;
  const pass = Number((out.match(/(\d+) pass/) || [])[1] || 0);
  const fail = Number((out.match(/(\d+) fail/) || [])[1] || 0);
  ok(pass > 0, 'zero tests ran');
  ok(r.status === 0 && fail === 0, `${fail} tests fail`);
  return { note: `${pass} tests` };
});

for (const [id, title] of [['G2', 'contract'], ['G3', 'adapter live'], ['G4', 'gateway'], ['G5', 'canary'], ['G6', 'production'], ['G7', 'prod authed'], ['G8', 'in chat, end to end']]) {
  await level(id, title, async () => ({ notRun: id === 'G8' ? 'chat reads the login rows from the copy in flisk-inference and the coding agent runs in flisk-sh/code: neither is run from here' : 'a local connector has no upstream and no gateway call' }));
}

const w = Math.max(...results.map((r) => r[1].length));
console.log('\nclaude-local gates');
for (const [id, title, verdict, note] of results) console.log(`${id}  ${verdict.padEnd(7)} ${title.padEnd(w)}  ${note}`);
const failed = results.filter((r) => r[2] === 'FAIL').length;
const notRun = results.filter((r) => r[2] === 'NOT RUN').length;
console.log(`\n${failed ? 'GATES FAILED' : 'no gate failed'}: ${results.length - failed - notRun} passed, ${failed} failed, ${notRun} not run${notRun ? ' (not run means not proven)' : ''}`);
process.exit(failed ? 1 : 0);
