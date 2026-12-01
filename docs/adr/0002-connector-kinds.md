# 0002. Connector kinds: oauth, user-key, platform, none

## Context

Connectors came in several shapes that the old `auth` field tried to cover in one list: GitHub and Thor sign in through a provider page, Linear was once a personal key, commerce will need a merchant's storefront token, fleet and host use Flisk's own provider keys, and maps needs nothing. `auth` mixed where the credential comes from (`fleet-key`, `github-oauth`) with who holds it. Code could not tell from the file whether a user must do something, so the connect UI and the vault rules were guessed per connector.

Platform keys were also at risk of being offered as user connections, or copied into the connectors vault, which would give every app a path to a Flisk-owned key.

## Decision

Every catalog file has a required `kind` with one of four values:

- **`oauth`**: the user approves once on the provider's page. The file has an `oauth` block (authorize and token addresses, scope, PKCE `S256`, the client document and the redirect). Public PKCE client only, never a secret. Example: thor, github, linear.
- **`user-key`**: the user pastes a key once. It is sealed in the vault and never shown again. Example: commerce (per store).
- **`platform`**: Flisk's own key. It stays in that service's own vault (fleet, host) and never enters the connectors vault. It is not shown as connectable. Example: fleet, host, google-maps.
- **`none`**: no authentication. Example: maps.

`oauth` requires an `oauth` block. `platform` and `none` must not have one. `validate.mjs` refuses a file without a valid kind. When `kind` is missing, code may derive it (`auth: none` gives `none`, an `oauth` block gives `oauth`, `fleet-key`, `host-key` or `google-api-key` give `platform`, anything else gives `user-key`), but files in this repo always state it.

## Consequences

- The connect UI and the vault treat a kind the same way everywhere: `oauth` and `user-key` appear as connectable; `platform` and `none` do not.
- Platform keys are never copied into the connectors vault, so an app that asks for a connection can never receive a Flisk-owned key.
- `auth` stays as a legacy label for the provider's sign-in host. It no longer decides behaviour.
- Adding a kind is an ADR change, not a validator edit.

Status: Accepted
