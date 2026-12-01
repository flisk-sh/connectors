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
- Verification: the signature is compared in constant time; `exp` is in the future and at most now plus 300; the app is known; `login` matches `^[A-Za-z0-9-]{1,39}$` and does not start with `anon-`.
- The token travels only in the `Authorization: App <token>` header, or in the form field `t` for the connect POST. Never in a URL.
- A token is never given to a pod, to browser JavaScript, or to a page. Browser calls to `/api/*` and `/mcp` (requests with an `Origin` header) are refused with 403.

## Consequences

- A leaked token works for at most five minutes and only for one app's scopes.
- An app's secret compromise lets an attacker mint tokens for that app only. Rotation is one secret per app, not one for all.
- Apps need a server to mint tokens. A purely client-side app cannot use connectors. This is intended.
- Two layers of checking (scope on the token, then the catalog's `access`) mean a token with scope `read` can never trigger a write.

Status: Accepted
