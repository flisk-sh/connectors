// The job that keeps the mail rules (ADR 0147). The domain also has rules of its owner: they must survive everything.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { harness } from './support.js';
import { newAddress } from '../src/mailbox.js';
import { DATABASE, ourAddress, plan, run } from '../scripts/mail-rules.mjs';

const A = newAddress(), B = newAddress(), C = newAddress();
const hex = (n) => n.toString(16).padStart(32, '0');
const rule = (address, over = {}) => ({ id: hex(1), matchers: [{ type: 'literal', field: 'to', value: `${address}@mail.flisk.si` }], actions: [{ type: 'worker', value: ['flisk-connectors'] }], ...over });
const OWNERS = [
  { id: 'hello', matchers: [{ type: 'literal', field: 'to', value: 'hello@flisk.si' }], actions: [{ type: 'forward', value: ['owner@example.com'] }] },
  { id: 'short', matchers: [{ type: 'literal', field: 'to', value: 'support@mail.flisk.si' }], actions: [{ type: 'worker', value: ['flisk-connectors'] }] },
  { id: 'other-worker', ...rule(C, { id: 'other-worker', actions: [{ type: 'worker', value: ['something-else'] }] }) },
  { id: 'forwarded', ...rule(C, { id: 'forwarded', actions: [{ type: 'forward', value: ['owner@example.com'] }] }) },
  { id: 'apex', matchers: [{ type: 'literal', field: 'to', value: `${C}@flisk.si` }], actions: [{ type: 'worker', value: ['flisk-connectors'] }] },
  { id: 'all', matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] },
];

test('a rule of the owner is never ours, whatever it looks like', () => {
  for (const r of OWNERS) expect(ourAddress(r)).toBe(null);
  expect(ourAddress(rule(A))).toBe(A);
  expect(plan(OWNERS, [], { stock: 0 }).drop).toEqual([]);
});

test('an open mailbox keeps its rule, a closed one and an unknown address lose it, the stock is filled up to the limit', () => {
  const rows = [{ address: A, used: 1, open: 1 }, { address: B, used: 1, open: 0 }];
  const p = plan([rule(A), rule(B), rule(C)], rows, { stock: 5, max: 4 });
  expect(p.drop.map((r) => r.address)).toEqual([B, C]);
  expect(p.forget).toEqual([B]);
  expect(p.add).toBe(3); // 1 rule stays, 4 are allowed
  expect(plan([], [{ address: A, used: 1, open: 1 }], { stock: 0 }).lost).toEqual([A]);
  expect(plan([], [{ address: A, used: 0, open: 0 }], { stock: 0 }).forget).toEqual([A]); // a free address with no rule would lose mail
});

function cloudflare(h, rules) {
  const calls = [];
  let next = 1000;
  const f = async (url, { method, headers, body }) => {
    const { pathname, searchParams } = new URL(url);
    const data = body && JSON.parse(body);
    calls.push(`${method} ${pathname.split('/').slice(-1)}`);
    expect(headers.authorization).toBe('Bearer test');
    const ok = (result) => Response.json({ success: true, result });
    if (pathname.endsWith('/zones')) return ok([{ id: hex(2), account: { id: hex(3) } }]);
    if (pathname.endsWith('/query')) return ok([{ results: h.db.raw.query(data.sql).all(...data.params) }]);
    if (method === 'GET') return ok(rules.slice((searchParams.get('page') - 1) * 50, searchParams.get('page') * 50));
    if (method === 'POST') { rules.push({ id: hex(++next), ...data }); return ok({}); }
    if (method === 'DELETE') { rules.splice(rules.findIndex((r) => r.id === pathname.split('/').at(-1)), 1); return ok({}); }
  };
  return { f, calls, rules };
}
const go = (h, cf, on, say = () => {}) => run({ token: 'test', on, f: cf.f, say });

test('switched on it fills the stock, a second run changes nothing, switched off it takes only its own rules away', async () => {
  const h = harness();
  const cf = cloudflare(h, [...OWNERS]);
  const said = [];
  await go(h, cf, true, (l) => said.push(l));
  expect(cf.rules.length).toBe(OWNERS.length + 40);
  const rows = h.db.raw.query('SELECT address FROM mail_addresses').all().map((r) => r.address).sort();
  expect(cf.rules.map(ourAddress).filter(Boolean).sort()).toEqual(rows);
  for (const a of rows) expect(said.join()).not.toContain(a); // the log is public
  await go(h, cf, true);
  expect(cf.rules.length).toBe(OWNERS.length + 40);
  h.db.raw.query('DELETE FROM mail_addresses').run();
  await go(h, cf, false);
  expect(cf.rules).toEqual(OWNERS);
});

test('a refusal of Cloudflare ends the job with an error, and no address is kept without its rule', async () => {
  const h = harness();
  const cf = cloudflare(h, []);
  const f = (url, init) => (init.method === 'POST' && url.endsWith('/rules') ? Response.json({ success: false, errors: [{ message: 'no permission' }] }, { status: 403 }) : cf.f(url, init));
  await expect(run({ token: 'test', on: true, f, say: () => {} })).rejects.toThrow('no permission');
  expect(h.db.raw.query('SELECT COUNT(*) AS n FROM mail_addresses').get().n).toBe(0);
});

test('the job writes to the database of the Worker', () => {
  expect(readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')).toContain(`database_id = "${DATABASE}"`);
});

test('an answer with something else than an id ends the job before it deletes anything', async () => {
  const h = harness();
  const cf = cloudflare(h, [rule(A, { id: '../../../zones/other' })]);
  await expect(go(h, cf, false)).rejects.toThrow('not an id');
  expect(cf.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
});
