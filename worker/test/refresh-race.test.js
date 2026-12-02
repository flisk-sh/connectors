// Concurrent calls near token expiry: one refresh per refresh token, and a loser never fails a connection the winner saved.
import { describe, expect, test } from 'bun:test';
import { DESC, NAME, NOW, appAuth, createUpstream, harness } from './support.js';
import { markNeedsReconnect, saveGrant } from '../src/vault.js';

const ENV_VAULT = { VAULT_KEY: 'vault-key-for-tests-0123456789' };

// The provider rotates refresh tokens (a used one gets invalid_grant) and takes 300 ms to refresh.
function rotatingProvider(up) {
  const used = new Set();
  let refreshes = 0;
  const fetch = async (url, init = {}) => {
    if (String(url) !== DESC.oauth.token) return up.fetch(url, init);
    await new Promise((r) => setTimeout(r, 300));
    const refresh = new URLSearchParams(init.body).get('refresh_token');
    if (used.has(refresh)) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
    used.add(refresh);
    refreshes += 1;
    return new Response(
      JSON.stringify({ access_token: `access-new-${refreshes}`, refresh_token: `r${refreshes + 1}-x`, expires_in: 3600 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  return { fetch, refreshes: () => refreshes };
}

describe('concurrent refresh near expiry (ADR 0007)', () => {
  test('two concurrent calls with an expiring grant both succeed and refresh once', async () => {
    const up = createUpstream({ accepted: ['access-new-1'] });
    const provider = rotatingProvider(up);
    const h = harness({ fetch: provider.fetch });
    await saveGrant(h.db, ENV_VAULT, 'alice', NAME, { access: 'stale', refresh: 'r1-x', expires: NOW + 10 }, NOW);
    const auth = await appAuth(['read']);
    const body = { connector: NAME, action: 'items_list', args: {} };
    const [a, b] = await Promise.all([h.post('/api/call', body, { auth }), h.post('/api/call', body, { auth })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(provider.refreshes()).toBe(1);
    const row = h.db.raw.query('SELECT status, refresh_version FROM grants WHERE login = ? AND connector = ?').get('alice', NAME);
    expect(row.status).toBe('ok');
    expect(row.refresh_version).toBe(1);
  });
});

describe('a failed refresh never overwrites a newer grant', () => {
  test('markNeedsReconnect with the version the failed token was read at leaves a grant saved since untouched', async () => {
    const h = harness({ fetch: createUpstream().fetch });
    await saveGrant(h.db, ENV_VAULT, 'alice', NAME, { access: 'a0', refresh: 'r0', expires: NOW + 10 }, NOW);
    // Another request claimed the refresh (version 0 -> 1) and saved the new grant.
    h.db.raw.run('UPDATE grants SET refresh_version = 1 WHERE login = ? AND connector = ?', ['alice', NAME]);
    await markNeedsReconnect(h.db, 'alice', NAME, 'refresh failed', NOW, 0);
    const row = h.db.raw.query('SELECT status FROM grants WHERE login = ? AND connector = ?').get('alice', NAME);
    expect(row.status).toBe('ok');
  });
});
