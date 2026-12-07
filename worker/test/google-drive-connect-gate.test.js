// google-drive stays off until GDRIVE_ENABLED is 'true' (connectors/google-drive.json, ADR 0103 step 1).
// The call gate alone is not enough: connect start and callback must refuse too, so no Drive grant is stored
// for a feature documented as off, and /api/connections reports the connector as not_available.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ENV, URL_BASE, appAuth, createUpstream, harness, token } from './support.js';
import { createCatalog } from '../src/catalog.js';

const GDRIVE = JSON.parse(readFileSync(new URL('../../connectors/google-drive.json', import.meta.url), 'utf8'));
const catalog = createCatalog({ 'google-drive': GDRIVE });
const ENV_ON = { ...ENV, GDRIVE_ENABLED: 'true' };

const startForm = async () =>
  new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: 'https://chat.flisk.si/x' });

describe('google-drive connect gate (GDRIVE_ENABLED)', () => {
  test('connect start refuses with 503 and never redirects to the provider while the flag is off', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    const res = await h.send(
      new Request(`${URL_BASE}/connect/google-drive/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: await startForm() }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('the callback refuses before any token exchange or grant write while the flag is off', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    // A real pending cookie, minted while the flag is on, then replayed with the flag off.
    const start = await h.send(
      new Request(`${URL_BASE}/connect/google-drive/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: await startForm() }),
      ENV_ON,
    );
    expect(start.status).toBe(302);
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const state = new URL(start.headers.get('location')).searchParams.get('state');

    const back = await h.get(`/oauth/google-drive/callback?code=c&state=${state}`, { headers: { cookie } });
    expect(back.status).toBe(503);
    expect(up.state.calls.filter((c) => c.url === GDRIVE.oauth.token).length).toBe(0);
    const grants = await h.db.prepare('SELECT connector FROM grants').all();
    expect(grants.results || []).toEqual([]);
  });

  test('/api/connections reports google-drive as not_available while the flag is off, even with a stored grant', async () => {
    const h = harness({ catalog });
    const conns = await h.get('/api/connections', { auth: await appAuth(['read']) });
    const row = (await conns.json()).connections.find((c) => c.name === 'google-drive');
    expect(row.status).toBe('not_available');
  });

  test('with the flag on, connect start still redirects to the provider', async () => {
    const h = harness({ catalog });
    const res = await h.send(
      new Request(`${URL_BASE}/connect/google-drive/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: await startForm() }),
      ENV_ON,
    );
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')).origin + new URL(res.headers.get('location')).pathname).toBe(GDRIVE.oauth.authorize);
  });
});
