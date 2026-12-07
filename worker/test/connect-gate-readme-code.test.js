// The worker README is the caller's contract. A connector whose enable flag is off answers 503 with the error code
// `unavailable` from connect start and callback (src/oauth.js), the same code the gateway uses for adapter gates.
// The README once promised `not_enabled`, which no route returns.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENV, URL_BASE, createUpstream, harness, token } from './support.js';
import { createCatalog } from '../src/catalog.js';

const README = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8');
const GDRIVE = JSON.parse(readFileSync(new URL('../../connectors/google-drive.json', import.meta.url), 'utf8'));
const catalog = createCatalog({ 'google-drive': GDRIVE });

describe('worker/README.md connect answer for a connector whose enable flag is off', () => {
  test('the README names the code the connect routes really answer (unavailable) and not not_enabled', () => {
    expect(README).not.toContain('not_enabled');
    expect(README).toMatch(/connect start and callback answer 503 `unavailable`/);
  });

  test('connect start with the flag off answers 503 unavailable, as the README says', async () => {
    const h = harness({ fetch: createUpstream().fetch, catalog });
    const form = new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: 'https://chat.flisk.si/x' });
    const res = await h.send(new Request(`${URL_BASE}/connect/google-drive/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }), ENV);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('unavailable');
  });
});
