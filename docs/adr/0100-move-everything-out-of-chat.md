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

## Status of each migration

Status as of the `flisk-sh/connectors` main branch (80fcca5). *Merged* means on main; PR numbers are in `flisk-sh/connectors`. Nothing here is deployed by this repo, and the end state test above has not been run yet.

| ADR | Connector(s) | Status | Still open |
|---|---|---|---|
| 0106 | `commerce`, `thor-storefront` | Merged (PR #22). Thor storefront is live; commerce adapter built | Login `connect=commerce-storefront` not built; shop-owner publish approval not wired |
| 0102 | `github`, `github-app` | `github` live through login (read only). `github-app` adapter built, PR #18 open, not merged | Merge PR #18 |
| 0101 | `linear` | Merged (PR #17). Adapter built | Provider app not registered for the connectors redirect; chat still runs its own Linear OAuth |
| 0108 | `web-search` | Adapter built, PR #21 open, conflicts with main | Rebase and merge PR #21 |
| 0109 | `weather` | Merged. Live | None listed |
| 0107 | `maps` | Merged (PR #19). Live | Service binding to flisk-maps not wired |
| 0103 | `google-drive` | Merged (PR #20). Adapter built, provider app not registered yet | Register the Google app; Drive scope may need verification; off until `GDRIVE_ENABLED` |
| 0104 | `notion` | Adapter built, PR #26 open, not merged | Merge PR #26 |
| 0105 | `slack` | Adapter built, PR #25 open, not merged | Merge PR #25 |
| 0110 | `fleet-computers` | Adapter built on branch `claude/connectors-port-fleet-0110`, not merged. The `fleet` catalog file is still on main | Open PR; `pod_create` approval model is open in 0110 |
| 0111 | `voice`, `ocr`, `citable`, `studio` | Merged (PR #24). Live, except photo OCR, which stays in chat (needs the AI binding) | `alexa` and `grow` not ported |
| 0112 | widgets and command parsers (`web`, `search`, `flisk-services`) | Not ported | Parsers and widget adapter still in chat |
| 0113 | `ranker` (not in the ADR 0100 order) | Merged (PR #23). Live; ADR 0113 is Proposed | Keyless JSON lookup by name is not built yet |
