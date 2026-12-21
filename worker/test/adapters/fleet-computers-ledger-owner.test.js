// The fleet_pods ledger row belongs to the login that started the pod. Another login's pod_stop (fleet answers 404 to a
// non-owner, which counts as stopped) must not delete the owner's row, or the hourly cleanup never stops that computer.
import { describe, expect, test } from 'bun:test';
import { createFakeD1 } from '../fake-d1.js';
import { call } from '../../src/adapters/fleet-computers.js';

const SECRET = 'fleet-secret-for-tests';
const ENV = { FLEET_SERVICE_SECRET: SECRET };
const PAST_OWNER_UNTIL = '2099-01-01T00:00:00.000Z';

function fleetStub(stopStatus) {
  return async (url, init = {}) => {
    const u = new URL(String(url));
    if (init.method === 'DELETE' && u.pathname === '/v1/pods/pod-bob') return new Response(null, { status: stopStatus });
    throw new Error(`unexpected fleet call ${init.method} ${u.pathname}`);
  };
}

function ledgerWithBobsPod() {
  const db = createFakeD1();
  db.raw
    .query('INSERT INTO fleet_pods (id, login, url, created, until) VALUES (?, ?, NULL, ?, ?)')
    .run('pod-bob', 'bob', '2026-06-01T00:00:00.000Z', PAST_OWNER_UNTIL);
  return db;
}
const rows = (db) => db.raw.query('SELECT id, login FROM fleet_pods ORDER BY id').all();

describe('pod_stop only forgets the ledger row of the caller', () => {
  for (const status of [200, 404, 410]) {
    test(`alice stopping bob's pod, fleet answers ${status}: bob's row stays`, async () => {
      const db = ledgerWithBobsPod();
      await call({ action: 'pod_stop', args: { id: 'pod-bob' }, env: ENV, fetch: fleetStub(status), login: 'alice', db });
      expect(rows(db)).toEqual([{ id: 'pod-bob', login: 'bob' }]);
    });
  }

  test("the owner stopping their own pod removes their row", async () => {
    const db = ledgerWithBobsPod();
    await call({ action: 'pod_stop', args: { id: 'pod-bob' }, env: ENV, fetch: fleetStub(200), login: 'bob', db });
    expect(rows(db)).toEqual([]);
  });
});
