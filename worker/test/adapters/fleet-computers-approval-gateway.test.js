// pod_create through the gateway (ADR 0110, ADR 0005): the pending record carries the approval line, a bad request is never parked,
// and fleet runs the pod only after the person approves it, once.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { ENV, appAuth, harness } from '../support.js';
import { FLEET_KEY_ENV } from '../fleet-key.js';

const FLEET_ENV = { ...ENV, ...FLEET_KEY_ENV };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fleetFetch(log) {
  return async (url, init) => {
    const u = new URL(String(url));
    log.push({ method: init.method, path: u.pathname, body: init.body });
    if (init.method === 'POST' && u.pathname === '/v1/pods') return json({ id: 'pod-7' });
    throw new Error(`unexpected fleet call ${init.method} ${u.pathname}`);
  };
}

const pendingRows = (h) => h.db.raw.query('SELECT id, action, status, summary FROM pending').all();

describe('pod_create waits for a person (ADR 0110)', () => {
  test('the 202 carries the approval line, and the pending row stores it', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: { cpu: 4, ram: 8, order: ['e2b'] } }, { auth: await appAuth(['spend']), env: FLEET_ENV });
    expect(res.status).toBe(202);
    const { pending } = await res.json();
    expect(pending.summary).toContain('4 vCPU and 8 GB RAM on providers in this order: e2b');
    expect(pendingRows(h)).toEqual([{ id: pending.id, action: 'pod_create', status: 'waiting', summary: pending.summary }]);
    expect(log.length).toBe(0);
  });

  test('a bad request is 400, creates no pending row and reaches no fleet call', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: { cpu: 0 } }, { auth: await appAuth(['spend']), env: FLEET_ENV });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'args' });
    expect(pendingRows(h).length).toBe(0);
    expect(log.length).toBe(0);
  });

  test('approve runs the pod once with the parked args, and the row ends done', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const { pending } = await (await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: {} }, { auth: await appAuth(['spend']), env: FLEET_ENV })).json();
    expect(log.length).toBe(0);

    const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
    expect(approved.status).toBe(200);
    expect((await approved.json()).result.data).toEqual({ id: 'pod-7' });
    expect(log.length).toBe(1);
    expect(JSON.parse(log[0].body)).toEqual({ cpu: 2, ram: 4, public: true });
    expect(pendingRows(h)[0].status).toBe('done');

    const again = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
    expect(again.status).toBe(410);
    expect(log.length).toBe(1);
  });

  test('pod_stop (write) carries its approval line too', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch([]) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_stop', args: { id: 'pod-7' } }, { auth: await appAuth(['write']), env: FLEET_ENV });
    expect((await res.json()).pending.summary).toBe('Stop pod pod-7; anything running in it ends');
  });
});

// The fleet_pods ledger (ADR 0110, migration step 2): an approved pod_create writes a row, so the hourly cleanup can stop a pod
// the gateway started; a pod_stop that fleet answers 200, 404 or 410 to removes it again.
describe('fleet_pods ledger for gateway-created pods (ADR 0110, step 2)', () => {
  const fetchFor = (log, stopStatus) => async (url, init) => {
    const u = new URL(String(url));
    log.push({ method: init.method, path: u.pathname });
    if (init.method === 'POST' && u.pathname === '/v1/pods') return json({ id: 'pod-7' });
    if (init.method === 'DELETE' && u.pathname === '/v1/pods/pod-7') return new Response(null, { status: stopStatus });
    throw new Error(`unexpected fleet call ${init.method} ${u.pathname}`);
  };
  const ledger = (h) => h.db.raw.query('SELECT id, login, created, until FROM fleet_pods').all();

  async function startPod(h) {
    const { pending } = await (await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: {} }, { auth: await appAuth(['spend']), env: FLEET_ENV })).json();
    const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
    expect(approved.status).toBe(200);
  }

  test('an approved pod_create writes its row, due two hours later, as the caller', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fetchFor([], 200) });
    await startPod(h);
    const rows = ledger(h);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ id: 'pod-7', login: 'alice' });
    expect(Date.parse(rows[0].until) - Date.parse(rows[0].created)).toBe(2 * 3600_000);
  });

  for (const status of [200, 404, 410]) {
    test(`an approved pod_stop that fleet answers ${status} removes the row`, async () => {
      const h = harness({ catalog: createCatalog(CATALOG), fetch: fetchFor([], status) });
      await startPod(h);
      const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_stop', args: { id: 'pod-7' } }, { auth: await appAuth(['write']), env: FLEET_ENV });
      const { pending } = await res.json();
      const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
      // 200, 404 and 410 all mean the pod is stopped (404 and 410: already gone), so the caller gets a success; the row is forgotten either way.
      expect(approved.status).toBe(200);
      expect(ledger(h)).toEqual([]);
    });
  }

  test('an approved pod_stop that fleet answers 500 keeps the row for the cron', async () => {
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fetchFor([], 500) });
    await startPod(h);
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_stop', args: { id: 'pod-7' } }, { auth: await appAuth(['write']), env: FLEET_ENV });
    const { pending } = await res.json();
    await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
    expect(ledger(h).map((r) => r.id)).toEqual(['pod-7']);
  });
});

// A pod id with a lone surrogate is refused at intake: no pending row is parked, so approving it can never reach fleet with the bad text.
describe('pod_share with a lone surrogate in the pod id is refused at intake (400, nothing parked)', () => {
  test('the intake is 400, no pending row is written, and fleet is never called', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_share', args: { id: 'pod\ud800', port: 80 } }, { auth: await appAuth(['write']), env: FLEET_ENV });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'args' });
    expect(pendingRows(h).length).toBe(0);
    expect(log.length).toBe(0);
  });
});
