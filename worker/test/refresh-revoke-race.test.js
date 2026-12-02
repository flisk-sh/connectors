// A token refresh already in flight when the user revokes must not undo the revoke when it finishes.
import { describe, expect, test } from 'bun:test';
import { DESC, ENV, NAME, NOW, appAuth, createUpstream, harness } from './support.js';
import { saveGrant } from '../src/vault.js';

describe('refresh racing a revoke', () => {
  test('a refresh that finishes after revoke-all leaves the connection revoked', async () => {
    const up = createUpstream();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let tokenHit;
    const reached = new Promise((resolve) => {
      tokenHit = resolve;
    });
    const fetch = async (url, init) => {
      if (String(url) === DESC.oauth.token) {
        tokenHit();
        await gate;
      }
      return up.fetch(url, init);
    };
    // The clock is inside the 60 s refresh margin of the grant below, so the read starts a refresh.
    const later = NOW + 3560;
    const h = harness({ now: () => later, fetch });
    const db = h.db;
    await saveGrant(db, ENV, 'alice', NAME, { access: 'access-0', refresh: 'refresh-0', expires: NOW + 3600 }, NOW);

    const read = h.post(
      '/api/call',
      { connector: NAME, action: 'items_list', args: {} },
      { auth: await appAuth(['read', 'manage'], { exp: later + 60 }) },
    );
    await reached;

    const revoked = await h.post('/api/revoke-all', {}, { auth: await appAuth(['manage'], { exp: later + 60 }) });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ revoked: 1 });

    release();
    await read;

    const conns = await h.get('/api/connections', { auth: await appAuth(['read'], { exp: later + 60 }) });
    const row = (await conns.json()).connections.find((c) => c.name === NAME);
    expect(row.status).toBe('not_connected');

    const stored = await db.prepare('SELECT grant_enc, revoked_at, status FROM grants WHERE login = ? AND connector = ?').bind('alice', NAME).first();
    expect(stored.revoked_at).not.toBeNull();
    expect(stored.grant_enc).toBeNull();
    expect(stored.status).toBe('revoked');
  });
});
