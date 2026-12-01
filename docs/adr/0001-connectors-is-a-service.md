# 0001. connectors.flisk.si is a service that owns every connector

## Context

Connections were spread over three places. `flisk-sh/login` held the GitHub OAuth app, the GitHub grant and the Thor flow. `flisk-sh/chat` held Linear's OAuth app, a personal key in its Settings, and its own `linear_tokens` table. Fleet and host kept their own keys. Each new connector therefore needed code in two or more repos, and every app (chat, build, code, account) could end up holding a provider token.

The catalog (`flisk-sh/connectors`) described what each service can do but connected nothing, so nobody could say which service actually held a given user's grant.

## Decision

`connectors.flisk.si` is one service with four jobs:

1. **Catalog.** It reads `connectors/<name>.json` from this repo and is the only place that says what a connector can do.
2. **Connect.** It runs every connect flow (OAuth with PKCE, or a one-time key paste). A site never holds an OAuth app or a client secret.
3. **Vault.** It keeps every user grant, sealed (see 0007).
4. **Gateway.** It makes every provider call for an app and returns the answer wrapped as untrusted data (see 0003 and 0004).

`login.flisk.si` is identity only: it says who the user is and issues nothing for connectors. Apps call connectors with an app token (see 0006). Apps never see a provider token.

Adding a connector is one JSON file in this repo. An optional `worker/src/adapters/<name>.js` is allowed only for an API that cannot be described in JSON.

## Consequences

- One place to audit grants, revoke them and rotate the vault key.
- `flisk-sh/login` loses its connector code (GitHub grant, Thor flow). Its copy of `thor.json` becomes legacy; this repo is the source.
- Chat's `linear_tokens` table and Settings key move into the vault. Until they do, chat keeps its own Linear path and the catalog says so.
- The gateway is a new availability dependency for every app that uses a connector. It must stay small and answer from the catalog without a second hop.
- Provider keys that are not a user's own sign-in still live in fleet's and host's vaults (see 0002).

Status: Accepted
