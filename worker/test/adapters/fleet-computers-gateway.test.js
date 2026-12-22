// Fleet through the gateway: a spend or write waits for a person and then runs once; a read is wrapped as untrusted data.
// The scope check and the second approval (410) are the same as for every connector.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { ENV, appAuth, harness } from '../support.js';
import { FLEET_KEY_ENV, fleetClaims } from '../fleet-key.js';

const FLEET_ENV = { ...ENV, ...FLEET_KEY_ENV };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Records every call to fleet; answers pod creation with an id and the pod list with one pod.
function fleetFetch(log) {
  return async (url, init) => {
    const u = new URL(String(url));
    if (u.origin !== 'https://fleet.flisk.si') throw new Error(`unexpected url ${url}`);
    const action = init.method === 'POST' ? 'pod_create' : 'pod_list';
    const { login, why } = await fleetClaims(init.headers, action);
    log.push({ method: init.method, path: u.pathname, login, why, sharedSecret: init.headers['x-on-behalf-of'] });
    if (init.method === 'POST' && u.pathname === '/v1/pods') return json({ id: 'pod-1' });
    if (init.method === 'GET' && u.pathname === '/v1/pods') return json({ pods: [{ id: 'pod-1' }] });
    throw new Error(`unexpected fleet call ${init.method} ${u.pathname}`);
  };
}

describe('fleet-computers through the gateway', () => {
  test('pod_create is pending (202) and nothing reaches fleet until the person approves it, then it runs once', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const created = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: { cpu: 2 } }, { auth: await appAuth(['spend']), env: FLEET_ENV });
    expect(created.status).toBe(202);
    const { pending } = await created.json();
    expect(pending).toMatchObject({ connector: 'fleet-computers', action: 'pod_create' });
    expect(log.length).toBe(0);

    const approved = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
    expect(approved.status).toBe(200);
    expect((await approved.json()).result.data).toEqual({ id: 'pod-1' });
    expect(log).toEqual([
      { method: 'POST', path: '/v1/pods', login: 'alice', why: 'approved', sharedSecret: undefined },
    ]);

    const again = await h.post(`/api/pending/${pending.id}/approve`, {}, { auth: await appAuth(['approve']), env: FLEET_ENV });
    expect(again.status).toBe(410);
    expect(log.length).toBe(1);
  });

  test('a spend without the spend scope is refused 403 and never sent', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: {} }, { auth: await appAuth(['write']), env: FLEET_ENV });
    expect(res.status).toBe(403);
    expect(log.length).toBe(0);
  });

  test('a write (pod_stop) is pending until approved', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_stop', args: { id: 'pod-1' } }, { auth: await appAuth(['write']), env: FLEET_ENV });
    expect(res.status).toBe(202);
    expect(log.length).toBe(0);
  });

  test('a 200 KB pod_write_file is accepted through the gateway (202 pending), not refused by the 64 KB args cap', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_write_file', args: { id: 'pod-1', path: 'a.txt', content: 'a'.repeat(200 * 1024) } }, { auth: await appAuth(['write']), env: FLEET_ENV });
    expect(res.status).toBe(202);
    expect(log.length).toBe(0);
  });

  test('a 257 KB pod_write_file is refused 400 naming the 256 KB content limit, and nothing is sent', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_write_file', args: { id: 'pod-1', path: 'a.txt', content: 'a'.repeat(257 * 1024) } }, { auth: await appAuth(['write']), env: FLEET_ENV });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('256 KB');
    expect(log.length).toBe(0);
  });

  test('a read (pod_list) runs now with the fleet secret and comes back wrapped as untrusted data', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_list', args: {} }, { auth: await appAuth(['read']), env: FLEET_ENV });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { untrusted: true, source: 'fleet-computers', data: { pods: [{ id: 'pod-1' }] } } });
    expect(log).toEqual([{ method: 'GET', path: '/v1/pods', login: 'alice', why: 'approved', sharedSecret: undefined }]);
  });

  test('a read with no signing key is 503 unavailable and makes no call', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_list', args: {} }, { auth: await appAuth(['read']), env: ENV });
    expect(res.status).toBe(503);
    expect(log.length).toBe(0);
  });
});
