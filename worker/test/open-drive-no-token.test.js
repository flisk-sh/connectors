// open_drive makes no call (connectors/google-drive.json, ADR 0103), so it must answer without a Google grant.
// A capability that says needsToken: false skips the vault lookup; the other Drive actions still need a connection.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { ENV, appAuth, createUpstream, harness } from './support.js';
import { createCatalog } from '../src/catalog.js';

const GDRIVE = JSON.parse(readFileSync(new URL('../../connectors/google-drive.json', import.meta.url), 'utf8'));
const catalog = createCatalog({ 'google-drive': GDRIVE });
const ENV_ON = { ...ENV, GDRIVE_ENABLED: 'true' };

describe('google-drive open_drive without a grant', () => {
  test('open_drive answers the fixed My Drive link with no connection (200, not 409)', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    const res = await h.post(
      '/api/call',
      { connector: 'google-drive', action: 'open_drive', args: {} },
      { auth: await appAuth(['read']), env: ENV_ON },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      result: { untrusted: true, source: 'google-drive', data: { url: 'https://drive.google.com/drive/my-drive' } },
    });
    expect(up.state.calls.length).toBe(0);
  });

  test('search_files still needs a connection and answers 409 not_connected without one', async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, catalog });
    const res = await h.post(
      '/api/call',
      { connector: 'google-drive', action: 'search_files', args: { query: 'budget' } },
      { auth: await appAuth(['read']), env: ENV_ON },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('not_connected');
    expect(up.state.calls.length).toBe(0);
  });
});
