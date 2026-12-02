// With GDRIVE_ENABLED off (the default), a Drive call is refused 503 unavailable at call time, whether or not the person has a grant.
// The adapter's gate (disabledReason) decides before the connection is checked, so a disabled connector never tells the person to connect
// it, and never refreshes a token for it. connectors/google-drive.json, ADR 0103 step 1.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { saveGrant } from '../src/vault.js';
import { ENV, NOW, appAuth, createUpstream, harness } from './support.js';
import { createCatalog } from '../src/catalog.js';

const GDRIVE = JSON.parse(readFileSync(new URL('../../connectors/google-drive.json', import.meta.url), 'utf8'));
const catalog = createCatalog({ 'google-drive': GDRIVE });
const MESSAGE = 'Google Drive is not enabled yet';

describe('google-drive with GDRIVE_ENABLED off', () => {
  test('search_files with no grant answers 503 unavailable, not 409 not_connected, and makes no call', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    const res = await h.post(
      '/api/call',
      { connector: 'google-drive', action: 'search_files', args: { query: 'budget' } },
      { auth: await appAuth(['read']), env: ENV },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable', message: MESSAGE });
    expect(up.state.calls.length).toBe(0);
  });

  test('open_file with no grant answers 503 unavailable, not 409 not_connected', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    const res = await h.post(
      '/api/call',
      { connector: 'google-drive', action: 'open_file', args: { name: 'Budget' } },
      { auth: await appAuth(['read']), env: ENV },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable', message: MESSAGE });
    expect(up.state.calls.length).toBe(0);
  });

  test('search_files with a stored grant that is due for refresh answers 503 and never refreshes the token', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    const expired = { access: 'drive-access-1', refresh: 'drive-refresh-1', expires: NOW - 10 };
    await saveGrant(h.db, ENV, 'alice', 'google-drive', expired, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'google-drive', action: 'search_files', args: { query: 'budget' } },
      { auth: await appAuth(['read']), env: ENV },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable', message: MESSAGE });
    expect(up.state.calls.filter((c) => c.url === GDRIVE.oauth.token).length).toBe(0);
    expect(up.state.calls.length).toBe(0);
  });
});
