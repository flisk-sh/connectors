// A connector gated by a platformEnv <X>_ENABLED flag (notion, ADR 0104) must not start a connect while the flag is off.
// Before the fix, POST /connect/<name>/start answered 302 to the provider with NOTION_ENABLED unset.
import { describe, expect, test } from 'bun:test';
import { DESC, ENV, NAME, URL_BASE, createUpstream, harness, token } from './support.js';
import { createCatalog } from '../src/catalog.js';

const gatedCatalog = createCatalog({ [NAME]: { ...DESC, platformEnv: ['NOTION_ENABLED'] } });

async function start(h, env) {
  const form = new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: 'https://chat.flisk.si/settings' });
  return h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }), env);
}

describe('connect start is refused while the connector enabled flag is off', () => {
  test('NOTION_ENABLED unset: 503 not enabled yet, no redirect to the provider, no pending cookie', async () => {
    const h = harness({ fetch: createUpstream().fetch, catalog: gatedCatalog });
    const res = await start(h, ENV);
    expect(res.status).toBe(503);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toEqual({ error: 'unavailable', message: `${NAME} is not enabled yet` });
  });

  test('a flag that is not exactly "true" is still off', async () => {
    const h = harness({ fetch: createUpstream().fetch, catalog: gatedCatalog });
    for (const v of ['yes', '1', 'TRUE', '']) {
      const res = await start(h, { ...ENV, NOTION_ENABLED: v });
      expect(res.status).toBe(503);
    }
  });

  test('NOTION_ENABLED "true": the connect flow starts and answers 302 to the provider', async () => {
    const h = harness({ fetch: createUpstream().fetch, catalog: gatedCatalog });
    const res = await start(h, { ...ENV, NOTION_ENABLED: 'true' });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')).origin + new URL(res.headers.get('location')).pathname).toBe(DESC.oauth.authorize);
  });

  test('a connector with no enabled flag in platformEnv is not gated', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    const res = await start(h, ENV);
    expect(res.status).toBe(302);
  });
});
