// The grant vault: one sealed grant per (login, connector) in D1 table `grants`.
//
// grant_enc = "v1." + b64url(iv) + "." + b64url(ciphertext)
//   AES-GCM, 96-bit random iv, key = HKDF-SHA256(env.VAULT_KEY, salt "flisk-connectors-v1",
//   info "grant:<login>:<connector>"), additionalData "<login>|<connector>".
// A missing or empty VAULT_KEY throws VaultUnavailable (the handler answers 503). Never an empty key.

import { b64urlToBytes, bytesToB64url, encodeUtf8 } from './base64url.js';
import { notTheirs, wroteRow } from './github-id.js';

const SALT = 'flisk-connectors-v1';
const VERSION = 'v1';

export class VaultUnavailable extends Error {
  constructor() {
    super('vault unavailable: VAULT_KEY is not set');
    this.name = 'VaultUnavailable';
  }
}

export class VaultError extends Error {
  constructor(reason) {
    super(`vault refused: ${reason}`);
    this.name = 'VaultError';
    this.reason = reason;
  }
}

function vaultKey(env) {
  const key = env && env.VAULT_KEY;
  if (typeof key !== 'string' || key.length === 0) throw new VaultUnavailable();
  return key;
}

async function grantKey(env, login, connector) {
  const ikm = await crypto.subtle.importKey('raw', encodeUtf8(vaultKey(env)), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encodeUtf8(SALT),
      info: encodeUtf8(`grant:${login}:${connector}`),
    },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

const aad = (login, connector) => encodeUtf8(`${login}|${connector}`);

export async function sealGrant(env, login, connector, grant) {
  const key = await grantKey(env, login, connector);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(login, connector) },
      key,
      encodeUtf8(JSON.stringify(grant)),
    ),
  );
  return `${VERSION}.${bytesToB64url(iv)}.${bytesToB64url(ct)}`;
}

// Throws VaultError when the value is not ours or was sealed for another login/connector.
export async function openGrant(env, login, connector, sealed) {
  const parts = typeof sealed === 'string' ? sealed.split('.') : [];
  if (parts.length !== 3 || parts[0] !== VERSION) throw new VaultError('format');
  const key = await grantKey(env, login, connector);
  let plain;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(parts[1]), additionalData: aad(login, connector) },
      key,
      b64urlToBytes(parts[2]),
    );
  } catch {
    throw new VaultError('auth');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

const isoOf = (now) => new Date(now * 1000).toISOString();
const changesOf = (res) => (res && res.meta ? res.meta.changes : (res && res.changes) || 0);

/** Did the person end this connection for one app only (closeTo)? */
export const closedTo = (row, app) => !!row.closed_to && JSON.parse(row.closed_to).includes(app);

// Ends a connection for one app: signing out of Chat must not leave it open there, and must not stop an outside agent that uses the
// same one (ADR 0128, 0160). Answers the row count (0 or 1).
export async function closeTo(db, login, connector, app, now) {
  const res = await db
    .prepare(
      `UPDATE grants SET closed_to = json_insert(COALESCE(closed_to, '[]'), '$[#]', ?1), updated = ?2
       WHERE login = ?3 AND connector = ?4 AND grant_enc IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(grants.closed_to, '[]')) WHERE value = ?1)`,
    )
    .bind(app, isoOf(now), login, connector)
    .run();
  return changesOf(res);
}

// Row for one (login, connector), with the grant opened when it exists and is not revoked. githubId is the caller's GitHub id
// when known: a row stored for another id is not theirs. app: the app that asks, when known: a connection closed to it is none for it.
export async function loadGrant(db, env, login, connector, githubId, app) {
  const row = await db
    .prepare('SELECT * FROM grants WHERE login = ? AND connector = ?')
    .bind(login, connector)
    .first();
  if (!row || notTheirs(row.github_id, githubId)) return null;
  if (!row.grant_enc || row.revoked_at || closedTo(row, app)) return { row, grant: null };
  return { row, grant: await openGrant(env, login, connector, row.grant_enc) };
}

// Store (or replace) the sealed grant and mark the row ok. githubId: the writer's GitHub id when known.
export async function saveGrant(db, env, login, connector, grant, now, githubId = null) {
  const sealed = await sealGrant(env, login, connector, grant);
  const expires = typeof grant.expires === 'number' ? Math.floor(grant.expires) : null;
  await db
    .prepare(
      `INSERT INTO grants (login, connector, grant_enc, key_version, access_expires_at, refresh_version, status, last_error, updated, revoked_at, github_id)
       VALUES (?, ?, ?, 1, ?, 0, 'ok', NULL, ?, NULL, ?)
       ON CONFLICT(login, connector) DO UPDATE SET
         grant_enc = excluded.grant_enc,
         access_expires_at = excluded.access_expires_at,
         status = 'ok',
         last_error = NULL,
         updated = excluded.updated,
         revoked_at = NULL,
         closed_to = NULL,
         github_id = excluded.github_id`,
    )
    .bind(login, connector, sealed, expires, isoOf(now), githubId)
    .run();
  await wroteRow(db, login, githubId);
}

// Compare-and-set used before a refresh: bumps refresh_version only if it still equals `expected`.
// Returns true when this caller won the refresh; false means re-read the row and use the stored token.
export async function claimRefresh(db, login, connector, expected) {
  const res = await db
    .prepare(
      'UPDATE grants SET refresh_version = refresh_version + 1 WHERE login = ? AND connector = ? AND refresh_version = ?',
    )
    .bind(login, connector, expected)
    .run();
  return changesOf(res) > 0;
}

// Store the grant a refresh just obtained. Only lands while the row is still unrevoked and still at the
// refresh_version this refresh claimed (claimed + 1), so a revoke or a reconnect that happened during the
// refresh is never undone by it. Returns false when nothing was stored.
export async function saveRefreshedGrant(db, env, login, connector, grant, now, claimedVersion) {
  const sealed = await sealGrant(env, login, connector, grant);
  const expires = typeof grant.expires === 'number' ? Math.floor(grant.expires) : null;
  const res = await db
    .prepare(
      `UPDATE grants SET grant_enc = ?, key_version = 1, access_expires_at = ?, status = 'ok', last_error = NULL, updated = ?
       WHERE login = ? AND connector = ? AND refresh_version = ? AND revoked_at IS NULL`,
    )
    .bind(sealed, expires, isoOf(now), login, connector, claimedVersion + 1)
    .run();
  return changesOf(res) > 0;
}

// With expectedVersion, marks only while the row still has that refresh_version: a failure of an older refresh must not
// overwrite a grant that another request has saved since.
export async function markNeedsReconnect(db, login, connector, error, now, expectedVersion = null) {
  const guarded = expectedVersion !== null && expectedVersion !== undefined;
  const binds = [String(error || 'refresh failed').slice(0, 500), isoOf(now), login, connector];
  if (guarded) binds.push(expectedVersion);
  await db
    .prepare(
      `UPDATE grants SET status = 'needs_reconnect', last_error = ?, updated = ? WHERE login = ? AND connector = ?${guarded ? ' AND refresh_version = ?' : ''}`,
    )
    .bind(...binds)
    .run();
}

// Revoke every grant of one login: the sealed grant is deleted and each row is marked revoked.
// Returns the number of rows changed.
export async function revokeAll(db, login, now) {
  const res = await db
    .prepare(
      "UPDATE grants SET grant_enc = NULL, status = 'revoked', revoked_at = ?, updated = ?, refresh_version = refresh_version + 1 WHERE login = ? AND status != 'revoked'",
    )
    .bind(isoOf(now), isoOf(now), login)
    .run();
  return changesOf(res);
}

// One connector's grant for this login, marked revoked (Disconnect in chat or account). Answers the row count (0 or 1).
export async function revokeOne(db, login, connector, now) {
  const res = await db
    .prepare(
      "UPDATE grants SET grant_enc = NULL, status = 'revoked', revoked_at = ?, updated = ?, refresh_version = refresh_version + 1 WHERE login = ? AND connector = ?",
    )
    .bind(isoOf(now), isoOf(now), login, connector)
    .run();
  return changesOf(res);
}

export { vaultKey };

// Generic sealed blobs for short-lived server state (the OAuth pending cookie). Same format and key
// derivation as grants, with the HKDF info string chosen by the caller ("pending:<connector>").
async function keyAt(env, info) {
  const ikm = await crypto.subtle.importKey('raw', encodeUtf8(vaultKey(env)), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encodeUtf8(SALT), info: encodeUtf8(info) },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealAt(env, info, data) {
  const key = await keyAt(env, info);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encodeUtf8(info) }, key, encodeUtf8(JSON.stringify(data))),
  );
  return `${VERSION}.${bytesToB64url(iv)}.${bytesToB64url(ct)}`;
}

// Returns the sealed object, or null when it is forged, malformed or sealed for another info string.
export async function openAt(env, info, sealed) {
  const parts = typeof sealed === 'string' ? sealed.split('.') : [];
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  try {
    const key = await keyAt(env, info);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(parts[1]), additionalData: encodeUtf8(info) },
      key,
      b64urlToBytes(parts[2]),
    );
    return JSON.parse(new TextDecoder().decode(plain));
  } catch (err) {
    if (err instanceof VaultUnavailable) throw err;
    return null;
  }
}
