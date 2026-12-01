# 0100. Move every chat integration out of chat

Status: Accepted

## Context

chat.flisk.si still contains connector code, phrase parsers, widgets and third-party tool clients. Build and Code would have to copy them, and each copy would hold its own secrets and its own pod or token ledger. ADRs 0001-0008 make `flisk-sh/connectors` the connectors.flisk.si Worker that owns every connector. ADRs 0101-0112 record how each chat integration moves there.

## Decision

Chat keeps only presentation. Every connector, plugin, widget, phrase parser and third-party tool client moves to `flisk-sh/connectors`. Chat calls the gateway (`POST /api/call`, or `POST /mcp`) with an `fa1` app token and renders the result.

Adding a connector is one catalog file `connectors/<name>.json`, plus `worker/src/adapters/<name>.js` only for odd APIs.

Order is set by what other apps need first, then the rest.

## Migration order

| Order | ADR | Connector (name) | Kind | Notes |
|---|---|---|---|---|
| 1 | 0106 | `commerce`, `thor-storefront` | `oauth`, `none` | Shared by Build and Code. Storefront path is anonymous. |
| 2 | 0102 | `github`, `github-app` | `oauth`, `platform` | User token and GitHub App installation are separate connectors. |
| 3 | 0101 | `linear` | `oauth` | Replaces the phrase parser with the gateway. |
| 4 | 0108 | `web-search` | `none` | Search dispatch leaves `src/connectors.js`. |
| 5 | 0109 | `weather` | `none` | Anonymous `fa1` path needed. |
| 6 | 0107 | `maps` | `none` | Day-out and directions move to the connector. |
| 7 | 0103 | `google-drive` | `oauth` | |
| 8 | 0104 | `notion` | `oauth` | |
| 9 | 0105 | `slack` | `oauth` | Distinct vault HKDF label. |
| 10 | 0110 | `fleet-computers` | `platform` | Service secret only, no user vault row. |
| 11 | 0111 | `voice`, `ocr`, `alexa`, `citable`, `studio`, `grow` | `platform`, `none` | `upscale` is deleted, not migrated. |
| 12 | 0112 | `weather`, `maps`, `citable`, `web`, `search`, `flisk-services` | `none`, `platform` | Parsers and widget adapter. Overlaps 0107-0109 and 0111, which own those connectors. |

## Consequences

- Chat source loses its provider clients, phrase parsers and per-provider secrets, one ADR at a time.
- A phrase such as "my issues" now takes one model turn through `describe` and `call`.
- Write and spend actions always need an approved pending action in the gateway.
- Open items stay in their own ADRs (for example, the approval model for `pod_create` in 0110).

## End state test

`grep` over the chat repo for provider hosts (`api.linear.app`, `api.github.com`, `api.thorcommerce.io`, `api.notion.com`, `slack.com/api`, `open-meteo.com`, `fleet.flisk.si`) finds nothing except `connectors.flisk.si`.
