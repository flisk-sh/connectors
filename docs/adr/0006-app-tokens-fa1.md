# 0006. App tokens ("fa1") tell connectors who the user is

## Context

An app's server has to tell connectors which user is asking. Before this ADR each app had its own way: chat passed a login in a header, login issued a grant per site, and nothing stopped a token from showing up in a URL, a log line or a pod's environment. A token in a URL ends up in access logs, browser history and referrers. A token given to a pod or to browser JavaScript can be read by anything running there.

`login.flisk.si` already signs identity. Connectors need a narrower token: one app, one user, a few scopes, short life.

## Decision

An app token has the form:

```
token = "fa1." + b64url(JSON payload) + "." + b64url(HMAC-SHA256(secret_for_app, "fa1." + b64url(JSON payload)))
payload = {"app": "chat"|"account"|"build"|"code", "login": "<github login>", "exp": <unix seconds>, "scopes": ["read"|"write"|"spend"|"approve"|"manage"]}
```

- `b64url` is base64url without padding over the UTF-8 bytes.
- `exp` is at most 300 seconds ahead of issue.
- The app signs with its own secret, held in its server environment as `CONNECTORS_APP_SECRET`. The connectors service holds `APP_SECRETS`, a JSON object with one secret per app.
- Verification: the signature is compared in constant time; `exp` is in the future and at most now plus 300; the app is known; `login` matches `^[A-Za-z0-9-]{1,39}$` (or the guest form below) and no other `anon-` login is accepted.
- The token travels only in the `Authorization: App <token>` header, or in the form field `t` for the connect POST. Never in a URL.
- A token is never given to a pod, to browser JavaScript, or to a page. Browser calls to `/api/*` and `/mcp` (requests with an `Origin` header) are refused with 403.

## Guests

A chat visitor who is not signed in gets a login of the form `anon-<8 to 64 lowercase hex>` (`^anon-[0-9a-f]{8,64}$`). Verification accepts it and marks the claims `anon: true`. A guest may do one thing: read an action of a `kind: "none"` connector. The gateway (`/api/call`, the MCP `call` tool) answers 403 `{"error": "sign in"}` for a guest on any other action (oauth, user-key, platform, write, spend, approve, manage, revoke-all, connect). `GET /api/connections` and the MCP `list_connections` list only the `kind: "none"` connectors for a guest, and a guest's MCP `describe` of any other connector answers the same `sign in`. A guest has no grants, so nothing in the vault is reachable from a guest token.

## Consequences

- A leaked token works for at most five minutes and only for one app's scopes.
- An app's secret compromise lets an attacker mint tokens for that app only. Rotation is one secret per app, not one for all.
- Apps need a server to mint tokens. A purely client-side app cannot use connectors. This is intended.
- Two layers of checking (scope on the token, then the catalog's `access`) mean a token with scope `read` can never trigger a write.

Status: Accepted
