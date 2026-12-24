// A tiny in-memory stand-in for the Cloudflare D1 binding, backed by bun:sqlite.
// Supports prepare(sql).bind(...).first() / .all() / .run(), plus exec for the migration.
import { Database } from 'bun:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export function createFakeD1() {
  const db = new Database(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0))) db.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  const prepare = (sql) => {
    const make = (params) => ({
      bind: (...more) => make(more),
      first: async () => db.query(sql).get(...params) ?? null,
      all: async () => ({ results: db.query(sql).all(...params), success: true }),
      run: async () => {
        const res = db.query(sql).run(...params);
        return { success: true, meta: { changes: res.changes, last_row_id: Number(res.lastInsertRowid) } };
      },
    });
    return make([]);
  };
  // Not atomic here (D1's is): the statements run one after another.
  const batch = async (statements) => {
    const out = [];
    for (const s of statements) out.push(await s.run());
    return out;
  };
  return { prepare, batch, exec: (sql) => db.exec(sql), raw: db };
}
