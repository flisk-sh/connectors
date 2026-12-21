# 0126. Who signs in where: people, apps, services and outside agents

Status: Proposed again. Accepted on 2026-12-21, then rule 3 changed in review: `ship`, `learn` and `bot` call `fleet` directly with `fs1`, not through the gateway. Builds on [0001](0001-connectors-is-a-service.md), [0005](0005-write-and-spend-need-approval.md), [0006](0006-app-tokens-fa1.md) and [0123](0123-per-app-limits.md).

## In short

### Before

![Before: a person signs in through login.flisk.si or one of 8 sites with their own GitHub sign-in; Flisk apps use an fa1 token on the gateway; the gateway, chat, ship, learn and bot use shared secrets on fleet; an outside agent needs a key made by hand](0126-before.svg)

### After

![After: people sign in at login.flisk.si; Flisk apps and outside agents reach the gateway with an fa1 token or OAuth; the gateway, ship, learn and bot call Flisk services with a signed fs1 token](0126-after.svg)

1. **A person** signs in at `login.flisk.si`. As today.
2. **A Flisk app** that lets a model act calls the gateway with `fa1`. As today.
3. **A Flisk service that calls another** signs a short `fs1` token. New. It replaces the shared secrets. Details: [0127](0127-service-tokens-fs1.md).
4. **An outside agent** signs in with OAuth on `connectors.flisk.si`, once for all of Flisk. New. Details: [0128](0128-outside-agents-sign-in.md).

## Context

Every call between Flisk products has to answer two questions: which program is calling, and for which person. Today there are four answers, and no rule that says which one to use.

| Caller | Called | Proof today | Problem |
|---|---|---|---|
| A person's browser | a Flisk site | `login.flisk.si`: a 60-second Ed25519 token for one site | Not used everywhere. `chat`, `fleet`, `host`, `analytics`, `pages`, `learn`, `grow` and `flisk-inference` still have their own GitHub sign-in code (checked 2026-12-21). |
| A Flisk app's server | `connectors.flisk.si` | `fa1`: HMAC, one secret per app, 5 minutes (0006) | None. Works as decided. |
| `connectors`, `chat`, `ship`, `learn`, `bot` | `fleet` | A shared secret per calling site, plus `x-on-behalf-of: <login>` | Each secret can be revoked on its own, but none expires, and any one of them gives full access as any login. |
| An outside agent (claude.ai, Claude Code, a scheduled cloud task) | a private Flisk service | A key made by hand on that service, or nothing | claude.ai connectors sign in with OAuth and cannot send a pasted key. `connectors.flisk.si/mcp` takes only `fa1`, which an outside agent cannot make. |

Until this ADR, `docs/plan.md` asked: "May agents outside Flisk use these connectors in the first version?"

What happens without a rule: flisk-sh/analytics#220 gave one service its own OAuth server so that claude.ai could reach it. It was rejected. The next private service would have needed the same code, tables and consent page again, each a new place to get security wrong.

## Decision

One rule for each kind of caller. A service never invents its own.

### 1. A person signs in to a site: `login.flisk.si`

As today. A site checks the token with login's public key and keeps its own session cookie. No new service gets its own GitHub OAuth app. The older ones move over, one pull request each.

`login.flisk.si` stays identity only (0001). It issues nothing for connectors.

### 2. A model acts for a person: through the gateway

An app sends `fa1` (0006, 0123). The catalog, the per-app limits and the approval rule (0005) apply. The exception for model calls in 0115 stays.

### 3. A Flisk service calls another: `fs1`

The caller signs a token for one service, one person and one action. The called service holds public keys only, and a list of who may do what.

The gateway uses it for every private Flisk service. An app may also use it directly, but only for what a person started in that app, such as pressing Deploy in ship. That press is the person's yes. When a model chooses the action, rule 2 applies.

### 4. An outside agent acts for a person: OAuth on `connectors.flisk.si`

The person adds one connector and signs in. No other Flisk service runs an OAuth server. The agent can read; a change waits until the person approves it.

Public, keyless MCP servers (citable, link-preview and the like) are not affected.

## Options

- **One rule per kind of caller (chosen).**
- **Everything through the gateway.** One path to check. But 0005 makes every write wait for a yes, and one ship deploy runs many commands on a computer. ship, learn and bot would stop working.
- **Each service decides.** What happens today, and how analytics#220 came about.

## Consequences

- A new private service needs one signature check and one catalog file. It needs no OAuth app, no token table and no secret.
- `connectors.flisk.si` becomes more critical, because the outside sign-ins live there.
- People are known by GitHub login. GitHub lets a freed name be taken by someone else, who would then be that person to every service that keys by login. 0128 guards against this for agents. Moving `fa1` and the vault to the GitHub id is not decided here.

## Order of work

Each as its own pull request:

1. `fs1` in this repo: signing, checking, and the keys (0127).
2. `fleet` accepts `fs1` next to its shared secrets. connectors, chat, ship, learn and bot switch one by one. Then the secrets go.
3. Sign-in for outside agents, and approvals in `account` (0128).
4. One private service as the first user, with its own `add-<name>-connector` ADR (0119).
5. The older sites move to `login.flisk.si`.

## Decided by the owner

1. Outside agents may use Flisk connectors, as in rule 4.
2. `fs1` replaces the shared secrets, starting with fleet. It is not only for new services.
3. Hand-made keys on services (`analytics`, `inference`) stay for scripts, on that service only. They are never the way one Flisk service calls another.
