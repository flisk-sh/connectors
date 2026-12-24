// Keeps the mail rules of the task mailbox (ADR 0147): each address on mail.flisk.si needs a rule of its own, because Cloudflare has no
// catch-all on a subdomain. Run by .github/workflows/mail-rules.yml with a token of its own. The Worker reads mail from strangers, so
// it has no such token: with one, whoever broke into it could send the mail of flisk.si elsewhere.
//
// It only ever deletes a rule that matches exactly one address of 26 letters on mail.flisk.si and goes to our Worker. Every other rule
// of the domain belongs to somebody else and is not touched.
import { MAIL_DOMAIN, MAIL_WORKER, MAX_RULES, STOCK } from '../src/mailbox-limits.js';
import { newAddress } from '../src/mailbox.js';

const OURS = new RegExp(`^([a-z2-7]{26})@${MAIL_DOMAIN.replaceAll('.', '\\.')}$`);

/** The address of a rule that is ours, else null. */
export function ourAddress(rule) {
  const [m, ...moreMatchers] = rule.matchers ?? [];
  const [a, ...moreActions] = rule.actions ?? [];
  if (moreMatchers.length || moreActions.length || m?.type !== 'literal' || m.field !== 'to' || a?.type !== 'worker' || a.value?.[0] !== MAIL_WORKER) return null;
  return OURS.exec(m.value ?? '')?.[1] ?? null;
}

/** What to do. rows: every address we know, with used (0 or 1) and open (its mailbox takes mail). */
export function plan(rules, rows, { stock = STOCK, max = MAX_RULES } = {}) {
  const ours = rules.map((r) => ({ id: r.id ?? r.tag, address: ourAddress(r) })).filter((r) => r.address);
  const has = new Set(ours.map((r) => r.address));
  const keep = new Set(rows.filter((r) => (r.used ? r.open : has.has(r.address))).map((r) => r.address));
  const free = rows.filter((r) => !r.used && has.has(r.address)).length;
  const kept = ours.filter((r) => keep.has(r.address)).length;
  return {
    drop: ours.filter((r) => !keep.has(r.address)),
    forget: rows.filter((r) => !keep.has(r.address)).map((r) => r.address),
    add: Math.max(0, Math.min(stock - free, max - kept)),
    lost: rows.filter((r) => r.used && r.open && !has.has(r.address)).map((r) => r.address), // an open mailbox without its rule
  };
}

// The database of worker/wrangler.toml; a test keeps the two the same.
export const DATABASE = '50c2766b-df65-4cb8-b6c6-8f9c8957b0b9';
const ZONE = 'flisk.si';

// An id of Cloudflare goes into the address of a request, also of one that deletes: anything else than an id ends the job.
const idOf = (value) => {
  if (!/^[0-9a-f]{32}$/.test(value ?? '')) throw new Error('Cloudflare answered with something that is not an id');
  return BigInt(`0x${value}`).toString(16).padStart(32, '0'); // written again from the number, so nothing else can come along
};

export async function run({ token, on, f = fetch, address = newAddress, say = console.log }) {
  const api = async (method, path, body) => {
    const res = await f(`https://api.cloudflare.com/client/v4${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${(data.errors ?? []).map((e) => e.message).join('; ')}`);
    return data;
  };
  const sql = async (text, params = []) => (await api('POST', `/accounts/${idOf(zone.account.id)}/d1/database/${DATABASE}/query`, { sql: text, params })).result[0].results;
  const zone = (await api('GET', `/zones?name=${ZONE}`)).result[0];
  if (!zone) throw new Error(`the token does not see ${ZONE}`);
  const rulesPath = `/zones/${idOf(zone.id)}/email/routing/rules`;
  const rules = [];
  for (let page = 1; ; page++) {
    const got = (await api('GET', `${rulesPath}?per_page=50&page=${page}`)).result;
    rules.push(...got);
    if (got.length < 50) break;
  }
  // The rules are read first: an address made or taken in between is then still known below.
  const rows = await sql(`SELECT a.address, a.used, EXISTS (SELECT 1 FROM mailboxes b WHERE b.address = a.address AND b.closed_at IS NULL AND b.delete_after > ?) AS open FROM mail_addresses a`, [Math.floor(Date.now() / 1000)]);
  const todo = plan(rules, rows, on ? {} : { stock: 0 });
  const rule = async (a) => api('POST', rulesPath, {
    name: 'task mailbox (connectors ADR 0147)', enabled: true, matchers: [{ type: 'literal', field: 'to', value: `${a}@${MAIL_DOMAIN}` }], actions: [{ type: 'worker', value: [MAIL_WORKER] }],
  });
  for (const r of todo.drop) await api('DELETE', `${rulesPath}/${idOf(r.id)}`);
  // A free address that somebody took a moment ago is not forgotten.
  for (const a of todo.forget) await sql('DELETE FROM mail_addresses WHERE address = ? AND (used = 0 OR NOT EXISTS (SELECT 1 FROM mailboxes b WHERE b.address = mail_addresses.address AND b.closed_at IS NULL))', [a]);
  for (const a of todo.lost) await rule(a);
  // The rule first, then the row: an address is never given out before mail can reach it.
  for (let i = 0; i < todo.add; i++) { const a = address(); await rule(a); await sql('INSERT INTO mail_addresses (address) VALUES (?)', [a]); }
  // Counts only: an address is private to the person who has it, and this log is public.
  say(`rules: ${todo.add} made, ${todo.lost.length} made again, ${todo.drop.length} removed; ${rules.length} on the domain before`);
  return todo;
}

if (import.meta.main) {
  const { MAIL_RULES_TOKEN: token, MAILBOX_RULES: rules } = process.env;
  if (!token) console.log('::notice::MAIL_RULES_TOKEN is not there yet (flisk-sh/secrets makes it). Nothing done.');
  else await run({ token, on: rules === '1' });
}
