# connectors

One description per service of what it can do, so Flisk products and agents can share it.

**Status: first draft.** These are description files and a checker. Nothing here connects accounts, stores keys,
calls a service or enforces approval.

| Connector | Kind | Auth | Actions | Status |
| --- | --- | --- | --- | --- |
| [fleet-computers](connectors/fleet-computers.json) | platform | fleet API key | 6 | adapter built (PR #27 merged as `fleet-computers`, ADR 0110); approval line and `pending.summary` merged (PR #34) |
| [host](connectors/host.json) | platform | host API key | 5 | catalog only (not in the ADR 0100 order) |
| [github](connectors/github.json) | oauth | github-oauth on connectors.flisk.si (ADR 0102); login.flisk.si, `connect=github-read` today | 4 (read only; `git_credential` returns a secret and is not callable) | live through login today; the connectors OAuth app is not registered yet |
| github-app | platform | GitHub App id and key (platform env) | no public actions (the review-bot reads and writes are internal, refused to callers) | adapter built (PR #18 merged); webhook receiver behind `GITHUB_APP_ENABLED` (PR #36); GitHub App not registered |
| [thor](connectors/thor.json) | oauth | login.flisk.si, `connect=thor` (Thor OAuth, PKCE) | 4 (Admin reads via Thor MCP; no write) | live through login |
| [commerce](connectors/commerce.json) | user-key | login.flisk.si, `connect=commerce-storefront` | 8 (Thor prices and hosted checkout; no pay or order action). `product_publish` and `product_update` answer 501 until Thor confirms its write API | adapter and login-brokered connect routes built (PR #22, #33); login side (`connect=commerce-storefront`) not in this repo |
| [thor-storefront](connectors/thor-storefront.json) | none | none (Thor public Storefront, anonymous) | 4 | live |
| [linear](connectors/linear.json) | oauth | Linear OAuth (moving to connectors.flisk.si) | 5 | adapter built, provider app not registered (connectors redirect not added to the Linear OAuth app) |
| [google-drive](connectors/google-drive.json) | oauth | Google OAuth | 3 | adapter built, client parser merged (PR #32), provider app not registered yet (off until `GDRIVE_ENABLED`) |
| notion | oauth | Notion OAuth | | adapter built (PR #26 merged), provider app not registered |
| slack | oauth | Slack OAuth | | adapter built (PR #25 merged), provider app not registered |
| web-search | none | none | | live (PR #21 merged) |
| [google-maps](connectors/google-maps.json) | platform | Google API key, billed | 2 | catalog only (not in the ADR 0100 order) |
| [maps](connectors/maps.json) | none | none (maps.flisk.si, free) | 3 | live |
| [weather](connectors/weather.json) | none | none (Open-Meteo, free) | 2 | live |
| [ranker](connectors/ranker.json) | none | none (ranker.flisk.si, public) | 3 (read only: trending, list, search) | live (ADR 0113 is Proposed) |
| [citable](connectors/citable.json) | none | none | 1 | live (ADR 0111) |
| [ocr](connectors/ocr.json) | none | none | 1 | live (ADR 0111); photo OCR still in chat |
| [voice](connectors/voice.json) | platform | none (public Edge token in the adapter) | 1 | live (ADR 0111) |
| [studio](connectors/studio.json) | none | none | 2 | live (ADR 0111) |
| alexa, grow | | | | alexa: port deferred; grow: not a connector, stays chat UI (ADR 0111, PR #35) |
| web, search, flisk-services, widget and command parsers | | | | client parsers and widget checks merged (PR #32, ADR 0112); `flisk-services` and the widget adapter not ported |

**Status key.** *live*: merged to main and needs no provider app or login grant that is missing. *adapter built, provider app not registered*: the code is in place, but the provider's OAuth app or the login connect does not exist yet, so nothing can connect. *adapter built, PR open*: on a branch or open PR, not on main. *not ported*: still in chat, or not started. Nothing in this table is deployed by this repo.

## The ecosystem

Every Flisk product calls the one gateway; the gateway runs each connector's capabilities (`R` read, `W` write, `$` spend: write and spend park for a person's approval). Blue boxes are Flisk products or Flisk-run services, grey ones are third parties. The picture is generated from `connectors/*.json`, so it matches the catalog: [docs/ecosystem.svg](docs/ecosystem.svg) (open it full size), source [docs/ecosystem.dot](docs/ecosystem.dot).

[![The Flisk connector ecosystem: products, the gateway, every connector with its capabilities, and the upstream services](docs/ecosystem.svg)](docs/ecosystem.svg)

After adding or changing a connector file, redraw with `bun docs/ecosystem.mjs` (needs Graphviz `dot`) and commit the `.dot` and `.svg` it writes.

## Gates: a connector is not "done" because its stub tests pass

Stub tests (level 1) prove the code does what its author expected. They do not prove the connector works. `worker/gates/<name>.gate.mjs` runs the levels after that, and prints PASS, FAIL or NOT RUN for each (NOT RUN is never counted as green). Every connector has one: `cd worker && bun run gate:<name>`, or `bun run gates` for all. Results of the run on 2026-12-03 (G7 needs `GATE_APP_TOKEN` and G8 needs `CONNECTORS_GATEWAY` on, so they are NOT RUN everywhere; OAuth and platform-key connectors cannot run their live levels without a grant or key, and say so):

| Connector | Passed | Failed | Not run | Failing levels |
|---|---|---|---|---|
| citable | 5 | 0 | 5 |  |
| commerce | 5 | 0 | 4 |  |
| fleet-computers | 5 | 0 | 4 |  |
| github | 4 | 0 | 4 |  |
| github-app | 5 | 0 | 4 |  |
| google-drive | 5 | 0 | 6 |  |
| google-maps | 4 | 1 | 5 | writes and spends wait for a person — places_search with a spend token answered 501, wanted 202 pending (or 409/503 when not connected or not enabled) |
| host | 3 | 2 | 3 | stub tests — zero tests ran in test/adapters/host.test.js; writes and spends wait for a person — host_start with a spend token answered 501, wanted 202 pending (or 409/503 when not connected or not enabled) |
| linear | 5 | 0 | 3 |  |
| maps | 7 | 1 | 2 | day_out returns something to do — day_out near Ljubljana within 50 km returned 0 places (count 0): maps.flisk.si has no places for it yet, so the capability answers nothing useful |
| notion | 5 | 0 | 3 |  |
| ocr | 7 | 0 | 3 |  |
| ranker | 7 | 0 | 3 |  |
| slack | 6 | 0 | 5 |  |
| studio | 7 | 0 | 3 |  |
| thor | 5 | 0 | 5 |  |
| thor-storefront | 4 | 0 | 5 |  |
| voice | 7 | 0 | 3 |  |
| weather | 7 | 0 | 2 |  |
| web-search | 7 | 0 | 3 |  |

| Level | What it proves |
|---|---|
| G0 catalog | the JSON and the adapter list the same capabilities, all read |
| G1 stub tests | the connector's unit tests ran (more than zero) and pass |
| G2 contract | the real upstream still answers in the shape the adapter parses |
| G3 adapter live | the adapter with the real fetch gives right answers (known places, F agrees with C, bad input is 400) |
| G4 gateway | the real gateway code in front of the real upstream: token, tampered token, unknown action, oversize, rate limit |
| G5 canary | a deliberately broken adapter fails G3, so the gates can fail |
| G6 production | connectors.flisk.si is up and refuses a call without a token |
| G7 prod authed | a signed app call to production returns data (needs `GATE_APP_TOKEN`, never committed) |
| G8 in chat | chat answers through the gateway (`CONNECTORS_GATEWAY` is off, so not yet) |

## connectors.flisk.si

`connectors.flisk.si` is one service that owns every connector: its catalog (these files), its connect flows, its vault and its gateway. `login.flisk.si` is identity only. Apps never see a provider token.

**Adding a connector is one file:** `connectors/<name>.json`, with a `kind` (`oauth`, `user-key`, `platform` or `none`). Add an optional `worker/src/adapters/<name>.js` only for an API that cannot be described in JSON.

The design is recorded in the ADRs:

- [0001](docs/adr/0001-connectors-is-a-service.md) connectors.flisk.si is a service
- [0002](docs/adr/0002-connector-kinds.md) connector kinds and where platform keys stay
- [0003](docs/adr/0003-small-gateway-surface.md) three gateway tools instead of merged provider tools
- [0004](docs/adr/0004-reads-really-read.md) reads really read: pinned operations, mutations refused
- [0005](docs/adr/0005-write-and-spend-need-approval.md) write and spend wait for the user's approval
- [0006](docs/adr/0006-app-tokens-fa1.md) app tokens (`fa1`) and where they may go
- [0007](docs/adr/0007-vault-and-refresh.md) vault schema, key per user and connector, refresh, revoke on sign-out
- [0008](docs/adr/0008-embed-widget.md) embed widget: no cookies in the frame, token by postMessage

Not yet: ads, which has no API to describe. Also not yet: the login side of the commerce connect (see below). See [docs/plan.md](docs/plan.md).

## Where connections live

Two repos, no third place:

- **`flisk-sh/login`** owns every sign-in and every *connect* flow: the GitHub OAuth app, the redirect, and what is kept afterwards. A site never has its own OAuth app or client secret. `login` hands a site a signed identity token, and for a connector a short-lived grant (GitHub today). A site that needs a connector asks `login`, not GitHub.
- **`flisk-sh/connectors`** (this repo) describes what each connector can do, so chat, agents and sites read one source. It holds no keys and connects nothing.

Provider keys that are not a user's own sign-in stay in fleet's and host's vaults.

Commerce (Thor) has an adapter and login-brokered connect routes on this side (`POST /connect/commerce/start` and `/done`, PR #33, ADR 0106). The login side (`connect=commerce-storefront`, the return URL and the grant field) is not in this repo and is not verified here. Per Thor's docs, a public Storefront project needs no token (anonymous requests are allowed) and a protected one needs `X-Thor-Storefront-Token`, which is secret. So a public store connects with ids only; how a merchant hands over a protected store's token (a login-hosted form, or a Thor OAuth flow if one exists) is undecided. Nobody is asked for a token in chat; until login can supply the grant a shop stays in preview. The Storefront schema exposes only categories, so the connector treats categories as collections (real collections need the Admin key, which has no vault home). No cart read or line update/remove operation was found in the thor-bff operations we looked at, so only create and add line are described. Unverified: the file has not been checked against Thor's public schema, no live store was contacted, and the REST paths `GET /categories` and `GET /cart/{id}/checkout-url` are guesses (it is open whether `checkoutUrl` comes back from CartCreate and CartAddLine instead, and whether these are login proxy routes rather than Thor routes). `commerce.json`, chat's future `capabilities/commerce.json` and login's `/commerce/` allow list must change together.

GitHub (read only) is built: see [flisk-sh/login](https://github.com/flisk-sh/login). Linear still runs inside `flisk-sh/chat` (its own OAuth app and `linear_tokens` table) and is the next one to move into `login`.

## A connector login runs (Thor today)

Anything can be a connector. For one with `kind: "oauth"`, the description holds everything provider-specific: the `oauth` block (authorize and token addresses, scope, RFC 8707 `resource`, PKCE, the client document and the redirect), the `mcp` server, and which MCP tools are allowed (`capabilities[].mcpTool` of the read actions). This file is now the source for Thor; the copy in `flisk-sh/login` is legacy and is no longer checked here. There is never a client secret: public PKCE clients only. The user approves once on the provider's page; nobody types an id or a token.

## Format

| Field | Meaning |
| --- | --- |
| `service`, `origin` | Name (same as the file name) and https address |
| `auth` | `none`, `login.flisk.si`, `fleet-key`, `host-key`, `github-oauth`, `linear-oauth` or `google-api-key` |
| `connect` | For `login.flisk.si`: the option a site passes to `login.flisk.si/start?connect=...` to get a grant (`github-read`, `commerce-storefront`) |
| `kind` | Required: `oauth` (the user approves once on the provider page; has an `oauth` block), `user-key` (the user pastes a key once), `platform` (Flisk's own key, stays in that service's vault, not connectable) or `none`. See [ADR 0002](docs/adr/0002-connector-kinds.md) |
| `capabilities[].graphql` | `true` on a GraphQL action: it must `POST`. A GraphQL read may `POST` and stays `read`, and its `input.operation` must be a query name (required on every read; the validator refuses names such as `CartAddLine`). A write needs no flag |
| `capabilities[].id`, `title`, `does` | What the action is |
| `capabilities[].http` | Method and path |
| `capabilities[].access` | `read`, `write` (changes something) or `spend` (may cost money) |
| `oauth` | Optional, for `login.flisk.si` connectors login signs in to: `authorize`, `token`, `scope`, `resource`, `pkce` (`S256`), `client`, `redirect`. Never a secret |
| `mcp`, `capabilities[].mcpTool` | Optional: the service's MCP server and the tool there that does the same action. Required on every read when `oauth` and `mcp` are both set: login runs only those tools |
| `capabilities[].returnsSecret` | `true` when the answer holds a credential. Do not log it or show it to a model |

`access` and `returnsSecret` are labels. Whatever uses a connector has to act on them.

The only cross-repo check is the studio one. `check-chat-copy.mjs` fails when chat's `capabilities/studio.json` disagrees with `connectors/studio.json` on ids, origin or links. It reads chat's copy from a sibling checkout (or `CHAT_STUDIO_JSON`). There is no fleet comparison: fleet's copy in chat was removed by ADR 0110, so `COPIES` is empty. CI runs the script on pushes, pull requests and daily, but its checkout has no chat copy, so the studio comparison does not run in CI today and the script reports nothing to compare. The script does not copy changes.

## Check

```bash
node validate.mjs
node --test validate.test.mjs
node check-chat-copy.mjs
```

## License

MIT, see [LICENSE](LICENSE).
