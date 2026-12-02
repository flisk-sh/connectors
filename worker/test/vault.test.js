import { describe, expect, test } from 'bun:test';
import { createFakeD1 } from './fake-d1.js';
import {
  VaultError,
  VaultUnavailable,
  claimRefresh,
  loadGrant,
  markNeedsReconnect,
  openGrant,
  revokeAll,
  saveGrant,
  sealGrant,
} from '../src/vault.js';

const NOW = 1_800_000_000;
const ENV = { VAULT_KEY: 'vault-key-for-tests-0123456789' };
const GRANT = { access: 'access-token-value', refresh: 'refresh-token-value', expires: NOW + 3600 };

describe('vault seal and open', () => {
  test('roundtrip returns the same grant', async () => {
    const sealed = await sealGrant(ENV, 'alice', 'thor', GRANT);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('access-token-value');
    expect(await openGrant(ENV, 'alice', 'thor', sealed)).toEqual(GRANT);
  });

  test('a grant sealed for one login is refused for another login', async () => {
    const sealed = await sealGrant(ENV, 'alice', 'thor', GRANT);
    await expect(openGrant(ENV, 'bob', 'thor', sealed)).rejects.toBeInstanceOf(VaultError);
  });

  test('a grant sealed for one connector is refused for another connector', async () => {
    const sealed = await sealGrant(ENV, 'alice', 'thor', GRANT);
    await expect(openGrant(ENV, 'alice', 'linear', sealed)).rejects.toBeInstanceOf(VaultError);
  });

  test('a missing VAULT_KEY throws VaultUnavailable, and an empty key is never used', async () => {
    await expect(sealGrant({}, 'alice', 'thor', GRANT)).rejects.toBeInstanceOf(VaultUnavailable);
    await expect(sealGrant({ VAULT_KEY: '' }, 'alice', 'thor', GRANT)).rejects.toBeInstanceOf(VaultUnavailable);
    await expect(openGrant(undefined, 'alice', 'thor', 'v1.a.b')).rejects.toBeInstanceOf(VaultUnavailable);
  });

  test('a value that is not in the v1 format is refused', async () => {
    await expect(openGrant(ENV, 'alice', 'thor', 'plain-text')).rejects.toBeInstanceOf(VaultError);
  });
});

describe('vault rows in D1', () => {
  test('save then load returns the opened grant; the row is ok', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', 'thor', GRANT, NOW);
    const { row, grant } = await loadGrant(db, ENV, 'alice', 'thor');
    expect(grant).toEqual(GRANT);
    expect(row.status).toBe('ok');
    expect(row.access_expires_at).toBe(NOW + 3600);
    expect(row.updated).toBe(new Date(NOW * 1000).toISOString());
  });

  test('loading a missing row returns null', async () => {
    const db = createFakeD1();
    expect(await loadGrant(db, ENV, 'alice', 'thor')).toBeNull();
  });

  test('markNeedsReconnect sets the status and keeps the sealed grant', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', 'thor', GRANT, NOW);
    await markNeedsReconnect(db, 'alice', 'thor', 'invalid_grant', NOW + 5);
    const row = await db.prepare('SELECT * FROM grants WHERE login = ?').bind('alice').first();
    expect(row.status).toBe('needs_reconnect');
    expect(row.last_error).toBe('invalid_grant');
    expect(row.grant_enc).toBeTruthy();
  });

  test('claimRefresh wins once per version', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', 'thor', GRANT, NOW);
    expect(await claimRefresh(db, 'alice', 'thor', 0)).toBe(true);
    expect(await claimRefresh(db, 'alice', 'thor', 0)).toBe(false);
    expect(await claimRefresh(db, 'alice', 'thor', 1)).toBe(true);
  });

  test('revokeAll marks every row of the login revoked, deletes the grant, and counts them', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', 'thor', GRANT, NOW);
    await saveGrant(db, ENV, 'alice', 'linear', GRANT, NOW);
    await saveGrant(db, ENV, 'bob', 'thor', GRANT, NOW);
    expect(await revokeAll(db, 'alice', NOW)).toBe(2);
    const rows = await db.prepare('SELECT login, grant_enc, revoked_at FROM grants ORDER BY login, connector').all();
    const alice = rows.results.filter((r) => r.login === 'alice');
    expect(alice.every((r) => r.grant_enc === null && r.revoked_at)).toBe(true);
    expect(rows.results.find((r) => r.login === 'bob').grant_enc).toBeTruthy();
    expect(await loadGrant(db, ENV, 'alice', 'thor')).toEqual({ row: expect.anything(), grant: null });
  });

  test('revokeAll counts only live rows, so a repeat revoke of the same login counts 0', async () => {
    const db = createFakeD1();
    await saveGrant(db, ENV, 'alice', 'thor', GRANT, NOW);
    await saveGrant(db, ENV, 'alice', 'linear', GRANT, NOW);
    expect(await revokeAll(db, 'alice', NOW)).toBe(2);
    expect(await revokeAll(db, 'alice', NOW + 60)).toBe(0);
    const rows = await db.prepare("SELECT revoked_at, updated FROM grants WHERE login = 'alice'").all();
    const firstRevokedAt = new Date(NOW * 1000).toISOString();
    expect(rows.results.every((r) => r.revoked_at === firstRevokedAt)).toBe(true);
  });
});
