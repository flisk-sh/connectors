# 0130. Add a ship connector

Status: Accepted (2026-12-24, by the owner). Follows [0119](0119-every-flisk-service-has-a-connector.md).

## In short

- `ship.flisk.si` puts a public GitHub repository online. Only a browser can use it today.
- A `ship` connector lets the Flisk CLI and agents use it through the gateway, with the sign-in and approval rules we already have.
- Reading is immediate. A deploy waits for the person's yes.

## Context

When this was written, ship's project routes accepted only its own session cookie (`src/session.js`), so no program could call them. `flisk ship` needs to ([flisk-cli ADR](https://github.com/flisk-sh/flisk-cli/tree/main/docs/design)).

## Decision

`connectors/ship.json` with three actions:

| Action | Effect | What it does |
|---|---|---|
| `projects` | read | Lists the person's projects, their state and their address |
| `deployment` | read | State, address and last log lines of one deployment |
| `deploy` | write | Takes `owner/name`. Creates the project if it is new, then deploys it |

- `deploy` is one action, so the person approves once. It returns the deployment id.
- The approval line names the repository and says it will be public: "Put octo/shop online at a public address".
- The gateway calls ship with a service JWT ([0129](0129-service-tokens-are-jwt.md)), at its public address, as it calls fleet and analytics. Ship's side is in ship's ADR 0028 and is built.
- Order: flisk-sh/secrets gives ship the gateway's public key first. Until then ship refuses every call, so `connectors/ship.json` is merged after it.
- Left out: secrets, provider keys, short names, stop and delete. They stay on ship's page.

## Options

- **A. A connector (chosen).** Approval, limits, records and disconnecting already have a design.
- **B. API keys made by ship.** Quick, but one more kind of key to store, limit and revoke. 0126 keeps hand-made keys for scripts on the services that already have them.

## Consequences

- Log lines come from the deployed app and may hold instructions or secrets the app printed. The gateway marks them as untrusted data.
- Checking on a deploy costs requests on two Workers. A caller waits at least 10 seconds between checks.
- A push already redeploys a live project (ship ADR 0015) with no approval. Approving a first deploy therefore also accepts later pushes, and the approval page must say so.
