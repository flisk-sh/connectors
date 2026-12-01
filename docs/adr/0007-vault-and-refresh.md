# 0007. Vault schema, per-user per-connector keys, refresh with compare-and-swap, revoke on sign-out

## Context

Grants (OAuth access and refresh tokens, or a pasted key) are the most sensitive data in the system. Three problems came up. Each grant was stored in plain form in more than one place (chat's `linear_tokens`, login's grant store). A single master key encrypts everything, so one leaked key exposes every user. And two requests can refresh the same token at once: a provider that rotates refresh tokens then invalidates one of the two new tokens, and the user has to reconnect.

Sign-out did not revoke connector grants, so a grant outlived the session that created it.

## Decision

Table `grants` in D1 (`flisk-connectors`, migration `0001_init.sql`):

```sql
CREATE TABLE grants (login TEXT NOT NULL, connector TEXT NOT NULL, grant_enc TEXT, key_version INTEGER NOT NULL DEFAULT 1,
  access_expires_at INTEGER, refresh_version INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ok', last_error TEXT,
  updated TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY (login, connector));
```

- `grant_enc` is AES-GCM over the JSON `{access, refresh, expires}`. The key is HKDF-SHA256 over `VAULT_KEY` with salt `flisk-connectors-v1` and info `grant:<login>:<connector>`, so each user and connector has its own key. The additional data is `<login>|<connector>`. Stored as `v1.<b64url iv>.<b64url ct>`.
- If `VAULT_KEY` is missing, the service answers 503. It never falls back to an empty key.
- Refresh runs when the access token expires within 60 seconds, or when the upstream answers 401. It runs once: `UPDATE grants SET ... , refresh_version = refresh_version + 1 WHERE login=? AND connector=? AND refresh_version=?`. If zero rows change, another request already refreshed; re-read the row and use the stored token.
- A failed refresh sets `status = needs_reconnect` and keeps `last_error`. It does not delete the grant.
- `POST /api/revoke-all` (app token, scope `manage`) marks every row for the login `revoked_at`, deletes `grant_enc`, and returns `{"revoked": n}`. Sign-out calls it.
- `key_version` lets a future key rotation re-seal rows without a flag day.

## Consequences

- A leaked D1 snapshot is useless without `VAULT_KEY`, and one user's ciphertext does not help with another's.
- Losing `VAULT_KEY` makes every grant unreadable. Rotation needs `key_version` and a re-seal job. Until that exists, the key is backed up with the Worker secrets.
- Compare-and-swap refresh can leave a loser request with one extra round trip. That is cheaper than a reconnect.
- Chat's `linear_tokens` table must be migrated and dropped; until then it is a second copy of a grant.

Status: Accepted
