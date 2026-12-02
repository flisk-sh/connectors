// A worker deployed before migrations/0002_pending_summary.sql is applied (the deploy has no migrate step): every write and spend
// must still reach a 202 with a pending row, and the approval line is kept only when the column exists.
import { describe, expect, test } from 'bun:test';
import { ENV, NAME, NOW, appAuth, createUpstream, harness } from './support.js';
import { saveGrant } from '../src/vault.js';

// The pending table as 0001_init.sql left it: no summary column.
const dropSummaryColumn = (h) => h.db.raw.exec('ALTER TABLE pending DROP COLUMN summary');
// A write parks only for a connected user, so alice has a grant.
const seedGrant = (h) => saveGrant(h.db, ENV, 'alice', NAME, { access: 'access-1', refresh: '', expires: null }, NOW);

describe('pending insert before migration 0002 is applied', () => {
  test('a write still answers 202 and parks a waiting row when the summary column is missing', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch });
    await seedGrant(h);
    dropSummaryColumn(h);
    const res = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: await appAuth(['write']) },
    );
    expect(res.status).toBe(202);
    const { pending } = await res.json();
    expect(pending).toMatchObject({ connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } });
    expect(h.db.raw.query('SELECT id, status FROM pending').all()).toEqual([{ id: pending.id, status: 'waiting' }]);
    expect(up.state.toolCalls.length).toBe(0);
  });

  test('with the migration applied the summary is stored with the row', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await seedGrant(h);
    const res = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: await appAuth(['write']) },
    );
    expect(res.status).toBe(202);
    const { pending } = await res.json();
    expect(h.db.raw.query('SELECT summary FROM pending WHERE id = ?').get(pending.id)).toEqual({ summary: pending.summary });
  });
});
