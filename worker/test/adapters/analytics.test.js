import { beforeAll, describe, expect, it } from 'bun:test';
import { base64url } from 'jose';
import { approvalSummary, call, ROUTES } from '../../src/adapters/analytics.js';
import { verifyServiceJwt } from '../../src/service-jwt.js';
import catalog from '../../../connectors/analytics.json';

const KID = '202612220000';
let env;
let publicKey;
beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  env = { [`FS1_KEY_${KID}`]: base64url.encode(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))) };
  publicKey = (await crypto.subtle.exportKey('jwk', pair.publicKey)).x;
});

const stub = (status, body) => {
  const seen = {};
  return { seen, fetch: async (url, init) => Object.assign(seen, { url, init }) && new Response(JSON.stringify(body ?? {}), { status }) };
};

describe('analytics adapter', () => {
  it('matches the catalog routes', () => {
    expect(catalog.capabilities.map((c) => [c.id, c.http])).toEqual(Object.entries(ROUTES).map(([id, [method, path]]) => [id, `${method} ${path}`]));
  });

  it('signs one action for the person, with their GitHub id, and puts the args in the query', async () => {
    const { seen, fetch } = stub(200, { ok: 1 });
    expect(await call({ action: 'stuck_visitors', args: { site: 'flisk.sh', days: 2 }, env, fetch, login: 'alice', githubId: 7 })).toEqual({ ok: 1 });
    expect(seen.url).toBe('https://analytics.flisk.si/api/stuck?site=flisk.sh&days=2');
    const got = await verifyServiceJwt(seen.init.headers.authorization.slice(7), {
      callers: { connectors: { keys: { [KID]: publicKey }, actions: ['stuck_visitors'], why: ['approved'] } },
      aud: 'https://analytics.flisk.si', action: 'stuck_visitors', now: Math.floor(Date.now() / 1000),
    });
    expect(got).toMatchObject({ login: 'alice', githubId: 7 });
  });

  it('sends the domain of add_site in the body and names it in the approval line', async () => {
    const { seen, fetch } = stub(200, {});
    await call({ action: 'add_site', args: { domain: 'Flisk.sh' }, env, fetch, login: 'alice' });
    expect(seen.init.body).toBe('{"domain":"flisk.sh"}');
    expect(approvalSummary('add_site', { domain: 'flisk.sh' })).toContain('flisk.sh');
    expect(() => approvalSummary('add_site', { domain: 'a b' })).toThrow();
  });

  it('turns refusals into plain answers and needs a key', async () => {
    for (const [status, want] of [[403, 403], [404, 404], [409, 403], [500, 502], [302, 502]]) {
      await expect(call({ action: 'list_sites', args: {}, env, fetch: stub(status).fetch, login: 'alice' })).rejects.toMatchObject({ status: want });
    }
    await expect(call({ action: 'list_sites', args: {}, env: {}, fetch: stub(200).fetch, login: 'alice' })).rejects.toMatchObject({ status: 503 });
  });
});
