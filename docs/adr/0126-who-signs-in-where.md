# 0126. Who signs in where: people, apps, services and outside agents

Status: Proposed. Builds on [0001](0001-connectors-is-a-service.md), [0005](0005-write-and-spend-need-approval.md), [0006](0006-app-tokens-fa1.md) and [0123](0123-per-app-limits.md).

## In short

### Before

![Before: a person signs in through login.flisk.si or one of 8 sites with their own GitHub sign-in; Flisk apps use an fa1 token on the gateway; the gateway, chat, ship, learn and bot use shared secrets on fleet; an outside agent needs a key made by hand](0126-before.svg)

### After

![After: people sign in at login.flisk.si; Flisk apps and outside agents go through connectors.flisk.si, with an fa1 token or OAuth; the gateway calls private Flisk services with a signed fs1 token](0126-after.svg)

1. **A person** signs in at `login.flisk.si`. As today.
2. **A Flisk app** calls the gateway with `fa1`. As today.
3. **The gateway** calls a Flisk service with `fs1`, a signed token good for one call's purpose and 60 seconds. New. It replaces the shared secrets.
4. **An outside agent** signs in with OAuth on `connectors.flisk.si`, once for all of Flisk. New.

Three questions for the owner are at the end.

## Context

Every call between Flisk products has to answer two questions: which program is calling, and for which person. Today there are four answers, and no rule that says which one to use.

| Caller | Called | Proof today | Problem |
|---|---|---|---|
| A person's browser | a Flisk site | `login.flisk.si`: a 60-second Ed25519 token for one site | Not used everywhere. `chat`, `fleet`, `host`, `analytics`, `pages`, `learn`, `grow` and `flisk-inference` still have their own GitHub sign-in code (checked 2026-12-21). |
| A Flisk app's server | `connectors.flisk.si` | `fa1`: HMAC, one secret per app, 5 minutes (0006) | None. Works as decided. |
| `connectors`, `chat`, `ship`, `learn`, `bot` | `fleet` | A shared secret per calling site, plus `x-on-behalf-of: <login>` | Each secret can be revoked on its own, but none expires, and any one of them gives full access as any login. |
| An outside agent (claude.ai, Claude Code, a scheduled cloud task) | a private Flisk service | A key made by hand on that service, or nothing | claude.ai connectors sign in with OAuth and cannot send a pasted key. `connectors.flisk.si/mcp` takes only `fa1`, which an outside agent cannot make. |

`docs/plan.md` still asks: "May agents outside Flisk use these connectors in the first version?"

What happens without a rule: flisk-sh/analytics#220 gave one service its own OAuth server so that claude.ai could reach it. It was rejected. The next private service would have needed the same code, tables and consent page again, each a new place to get security wrong.

## Decision

One rule for each kind of caller. A service never invents its own.

### 1. A person signs in to a site: `login.flisk.si`

As today. A site checks the token with login's public key and keeps its own session cookie. No new service gets its own GitHub OAuth app. The older ones move over, one pull request each.

`login.flisk.si` stays identity only (0001). It issues nothing for connectors.

### 2. A Flisk app calls for a person: `fa1` to the gateway

As today (0006, 0123). An app does not call another Flisk service directly for a person. It goes through the gateway, so the catalog, the approval rule and the per-app limits always apply. The exception for model calls in 0115 stays.

### 3. The gateway calls a Flisk service: a signed service token, `fs1`

`connectors` signs a token for each call. It replaces the shared secret and `x-on-behalf-of`.

```
token   = "fs1." + b64url(JSON payload) + "." + b64url(Ed25519 signature over "fs1." + b64url(JSON payload))
payload = {"iss": "https://connectors.flisk.si", "aud": "<service origin>", "login": "<github login>",
           "app": "<app that asked>", "action": "<catalog action id>", "access": "read"|"write"|"spend",
           "iat": <unix seconds>, "exp": <at most 60 seconds after iat>}
```

- It travels only in `Authorization: Service <token>`. Never in a URL, never logged.
- The service checks the signature with the public key from `connectors.flisk.si/key`, then `iss`, `aud` and `exp`. It holds no secret.
- The service maps `action` to its own route and refuses a token for another action. It also applies its own rules for that login, such as an allow list.
- A `write` or `spend` token is signed only after the person approved (0005).
- Only `connectors` signs `fs1`. The private key never leaves its Worker.

### 4. An outside agent calls for a person: OAuth on `connectors.flisk.si`, once for all of Flisk

The person adds one connector, `https://connectors.flisk.si/mcp`, and signs in. No other Flisk service runs an OAuth server.

- OAuth 2.1: authorization code with PKCE `S256`, public clients only, discovery documents, dynamic client registration.
- `connectors` learns who the person is from `login.flisk.si` (rule 1), then shows its own consent page.
- On that page the person picks which connectors the agent may use. None is ticked in advance.
- The agent gets the same three tools as every app (0003) and is one more entry in `app-policy.js`, named `agent`. It has scopes `read`, `write` and `spend`, never `approve` or `manage`. So a write or spend waits until the person approves it on a Flisk page, and an unattended run can only read.
- Codes go only to an allow list of redirect addresses: Claude's callback, and `http://localhost` or `http://127.0.0.1` for apps on the person's own computer. Another agent product is a pull request here.
- An access token lasts one hour and works only on `connectors.flisk.si/mcp`. A refresh token lasts 90 days and changes on every use; reuse of an old one ends the connection. Only hashes are stored.
- `account.flisk.si` lists connected agents and disconnects them.

Public, keyless MCP servers (citable, link-preview and the like) are not affected.

## Options for outside agents

- **A. OAuth on `connectors.flisk.si` (recommended).** One consent page, one token store, one place to disconnect. The catalog, approval and limits already live there. Risk: a flaw or an outage there affects every connector.
- **B. OAuth on `login.flisk.si`.** The usual home for an OAuth server. But 0001 says login issues nothing for connectors, login stores nothing today, and consent needs the catalog, which is here.
- **C. OAuth in each service.** No shared dependency. But the same security code is copied per service, a person connects each one separately, and calls skip the gateway's approval rule. This was analytics#220.
- **D. No outside agents.** Nothing to build. Then claude.ai and scheduled cloud tasks cannot use private Flisk services at all.

## Options for the gateway calling a service

- **A. `fs1`, signed with Ed25519 (recommended).** A service holds only a public key, so a leak there forges nothing. A token is good for one service, one person, one action, 60 seconds. Same signature scheme as login's tokens, so the checking code is known.
- **B. Keep a shared secret per service.** Already works for fleet. A leak gives full access as any login until someone rotates it.
- **C. Cloudflare service bindings only.** No credential to leak, but it does not say which person or action, and it reaches only Workers on the same account.

## Consequences

- A new private service needs one signature check and one file here. It needs no OAuth app, no token table and no secret.
- `connectors.flisk.si` becomes more critical: it holds the signing key and the outside sign-ins. The key needs an owner and a rotation plan before rule 3 ships. `/key` should serve two keys, so a rotation does not cut calls.
- An `fs1` token can be replayed within its 60 seconds by whoever sees it. That is accepted for reads. A service whose writes are not safe to repeat has to refuse a repeated token.
- `fa1` carries a login and no GitHub id, so `fs1` does too. A renamed GitHub account is a new person to services. Fixing that means changing `fa1` and is not decided here.
- Free plan: outside agents add requests to the shared 100,000 a day. `mcp-front` was built because connector handshakes alone took about 62,000 on 2026-12-16. Whether it can answer them for a server that needs sign-in is not checked.
- Unattended runs cannot write. This follows 0005 and is intended.

## Order of work

Nothing is built until this is accepted. Then, each as its own pull request:

1. `fs1` signing and `/key` here, with a shared check that services import instead of copying.
2. `fleet` accepts `fs1` next to its shared secrets. The secrets go once chat, ship, learn and bot call through the gateway.
3. OAuth for outside agents here, and the list of connected agents in `account`.
4. One private service as the first user, with its own `add-<name>-connector` ADR (0119).
5. The older sites move to `login.flisk.si`.

Analytics could be the service in step 4: read-only actions, `kind: "platform"`, called with `fs1`. That is an example and is not decided here.

## Questions for the owner

1. May outside agents use Flisk connectors at all? Recommended: yes, as in rule 4. This also closes the question in `docs/plan.md`.
2. Should `fs1` replace the shared secrets, or only be used for new services? Recommended: replace, starting with fleet.
3. Do hand-made keys on services (`analytics`, `inference`) stay? Recommended: yes for scripts, on that service only, and never as the way one Flisk service calls another.
