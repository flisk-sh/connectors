// Gateway: an adapter's 501 passes through as 501 not_wired and its 503 (a connector that is not enabled yet) as 503
// unavailable; any other adapter error stays 502 upstream.
import { afterEach, describe, expect, test } from 'bun:test';
import { appAuth, harness } from './support.js';
import { createCatalog } from '../src/catalog.js';
import { ADAPTERS } from '../src/adapters.generated.js';

const STUB = 'gw-stub';
const catalog = createCatalog({
  [STUB]: {
    service: STUB,
    auth: 'fleet-key',
    origin: 'https://stub.example',
    capabilities: [{ id: 'probe', title: 'Probe', does: 'x', access: 'read', http: 'POST /probe', input: {} }],
  },
});

// Registers a mock adapter for the stub connector whose call() throws the given error.
function mockAdapter(err) {
  ADAPTERS[STUB] = {
    call: async () => {
      throw err;
    },
  };
}

afterEach(() => {
  delete ADAPTERS[STUB];
});

const probe = async (h) => h.post('/api/call', { connector: STUB, action: 'probe', args: {} }, { auth: await appAuth(['read']) });

describe('adapter error status', () => {
  test('an adapter error with status 501 answers 501 not_wired with its message', async () => {
    mockAdapter(Object.assign(new Error('thor_write_api_unconfirmed'), { status: 501 }));
    const res = await probe(harness({ catalog }));
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ error: 'not_wired', message: 'thor_write_api_unconfirmed' });
  });

  test('an adapter error with status 503 (not enabled yet) answers 503 unavailable with its message, not 502', async () => {
    mockAdapter(Object.assign(new Error('Google Drive is not enabled yet'), { status: 503 }));
    const res = await probe(harness({ catalog }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable', message: 'Google Drive is not enabled yet' });
  });

  test('a plain adapter error (no status) still answers 502 upstream', async () => {
    mockAdapter(new Error('boom'));
    const res = await probe(harness({ catalog }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream', message: 'boom' });
  });
});
