// pod_create through the gateway (ADR 0110, ADR 0005): the pending record carries the approval line, a bad request is never parked,
// and fleet runs the pod only after the person approves it, once.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { ENV, appAuth, harness } from '../support.js';

const FLEET_ENV = { ...ENV, FLEET_SERVICE_SECRET: 'fleet-secret-for-approval-tests' };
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
