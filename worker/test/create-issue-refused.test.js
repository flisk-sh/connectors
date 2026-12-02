// A write whose adapter checkWrite runs with a refused grant that has no refresh token answers 409 needs_reconnect, not 500.
import { describe, expect, test } from 'bun:test';
import { NOW, ENV, appAuth, harness } from './support.js';
import { saveGrant } from '../src/vault.js';
import { createCatalog } from '../src/catalog.js';

const LINEAR = {
  service: 'linear',
  kind: 'oauth',
  origin: 'https://api.linear.app',
  auth: 'linear-oauth',
  oauth: {
    authorize: 'https://linear.app/oauth/authorize',
    token: 'https://api.linear.app/oauth/token',
    scope: 'read,write',
    pkce: 'S256',
    client: 'https://connectors.flisk.si/oauth/linear-client.json',
    redirect: 'https://connectors.flisk.si/oauth/linear/callback',
  },
  capabilities: [{ id: 'create_issue', title: 'Create an issue', does: 'Creates one issue.', access: 'write', input: {} }],
};

// Linear refuses every GraphQL call with 401 (the access token was revoked).
const revokedLinear = async (url) => {
  if (String(url) === 'https://api.linear.app/graphql') return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
  throw new Error(`unexpected upstream call: ${url}`);
};

describe('create_issue with a refused Linear grant', () => {
  test('a refused grant with no refresh token is 409 needs_reconnect, not 500', async () => {
    const h = harness({ fetch: revokedLinear, catalog: createCatalog({ linear: LINEAR }) });
    await saveGrant(h.db, ENV, 'alice', 'linear', { access: 'access-revoked', expires: NOW + 3600 }, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'linear', action: 'create_issue', args: { title: 'Тест 🚀', team: 'ENG' } },
      { auth: await appAuth(['write']) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('needs_reconnect');
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
  });
});
