// A guest (anon login, ADR 0006) may run the one public read of fleet-computers: providers (the public price list, catalog "public": true).
// Every other fleet action stays signed-in only. Nothing here changes a signed-in user's calls.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { ENV, appAuth, harness } from '../support.js';
import { FLEET_KEY_ENV } from '../fleet-key.js';

const FLEET_ENV = { ...ENV, ...FLEET_KEY_ENV };
const GUEST = { login: 'anon-0123456789abcdef' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function fleetFetch(log) {
  return async (url, init) => {
    const u = new URL(String(url));
    if (u.origin !== 'https://fleet.flisk.si') throw new Error(`unexpected url ${url}`);
    log.push({ method: init.method, path: u.pathname });
    if (init.method === 'GET' && u.pathname === '/v1/prices') {
      return json({ size: 'small', prices: [{ provider: 'e2b', name: 'E2B', price: '0.10/h' }] });
    }
    if (init.method === 'GET' && u.pathname === '/v1/pods') return json({ pods: [] });
    if (init.method === 'POST' && u.pathname === '/v1/pods') return json({ id: 'pod-1' });
    throw new Error(`unexpected fleet call ${init.method} ${u.pathname}`);
  };
}

describe('fleet-computers providers for a guest (public price list)', () => {
  test('a guest may read providers with no sign-in; the answer is the public price list, wrapped as untrusted data', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'providers', args: {} }, { auth: await appAuth(['read'], GUEST), env: FLEET_ENV });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.untrusted).toBe(true);
    expect(body.result.source).toBe('fleet-computers');
    expect(body.result.data.prices).toEqual([{ provider: 'e2b', name: 'E2B', price: '0.10/h' }]);
    expect(log).toEqual([{ method: 'GET', path: '/v1/prices' }]);
  });

  test('a guest read that is not public (pod_list) is still 403 sign in and nothing is sent to fleet', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_list', args: {} }, { auth: await appAuth(['read'], GUEST), env: FLEET_ENV });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'sign in' });
    expect(log).toEqual([]);
  });

  test('a guest spend (pod_create) is still 403 sign in and nothing is sent to fleet', async () => {
    const log = [];
    const h = harness({ catalog: createCatalog(CATALOG), fetch: fleetFetch(log) });
    const res = await h.post('/api/call', { connector: 'fleet-computers', action: 'pod_create', args: {} }, { auth: await appAuth(['read', 'spend'], GUEST), env: FLEET_ENV });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'sign in' });
    expect(log).toEqual([]);
  });
});
