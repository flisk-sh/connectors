# connectors

One description per service of what it can do, so Flisk products and agents can share it.

**Status: early.** This repo holds the description files, a checker, a client, and the connectors.flisk.si worker
(connect flows, vault and gateway). What is live is in the table below.

The Actions column counts callable actions as reported by `/api/connections`, excluding internal actions and actions that return secrets.

| Connector | Kind | Auth | Actions | Status |
| --- | --- | --- | --- | --- |
| [analytics](connectors/analytics.json) | platform | signed service JWT | 6 | adapter built (ADR 0134); visitor data needs its own tick |
| [ship](connectors/ship.json) | platform | signed service JWT | 5 | adapter built (ADR 0130, 0169, 0178); a deploy or a stop waits for the person's yes |
| [fleet-computers](connectors/fleet-computers.json) | platform | fleet API key | 9 | adapter built (PR #27 merged as `fleet-computers`, ADR 0110); approval line and `pending.summary` merged (PR #34) |
| [host](connectors/host.json) | user-key | the user's own host key (host.flisk.si/console) | 4 (`host_get` returns a credential and is not callable) | adapter built; nobody can connect yet (no paste-key connect screen) |
| [github](connectors/github.json) | oauth | a GitHub App on connectors.flisk.si where the person chooses the repositories ([ADR 0160](docs/adr/0160-github-for-chosen-repositories.md)); login.flisk.si, `connect=github-read` today | 7 (6 reads, and `save_change`, which waits for the person; `git_credential` returns a secret and is not callable) | live through login today; built here behind `GITHUB_ENABLED`, the app is not registered yet |
| [github-app](connectors/github-app.json) | platform | GitHub App id and key (platform env) | 0 (the review-bot reads and writes are internal, refused to callers) | adapter built (PR #18 merged); webhook receiver behind `GITHUB_APP_ENABLED` (PR #36); GitHub App not registered |
| [thor](connectors/thor.json) | oauth | Thor OAuth (PKCE S256, direct; no login.flisk.si) | 4 (Admin reads via Thor MCP; no write) | adapter built; Thor app consent works directly |
| [commerce](connectors/commerce.json) | user-key | login.flisk.si, `connect=commerce-storefront` | 8 (Thor prices and hosted checkout; no pay or order action). `product_publish` and `product_update` answer 501 until Thor confirms its write API | adapter and login-brokered connect routes built (PR #22, #33); login side (`connect=commerce-storefront`) not in this repo |
| [thor-storefront](connectors/thor-storefront.json) | none | none (Thor public Storefront, anonymous) | 4 | live |
| [linear](connectors/linear.json) | oauth | Linear OAuth (moving to connectors.flisk.si) | 5 | adapter built, provider app not registered (connectors redirect not added to the Linear OAuth app) |
| [google-drive](connectors/google-drive.json) | oauth | Google OAuth | 3 | adapter built, client parser merged (PR #32), provider app not registered yet (off until `GDRIVE_ENABLED`) |
| [notion](connectors/notion.json) | oauth | Notion OAuth | 2 | adapter built (PR #26 merged), provider app not registered |
| [slack](connectors/slack.json) | oauth | Slack OAuth | 3 | adapter built (PR #25 merged), provider app not registered |
| [web-search](connectors/web-search.json) | none | none | 4 | live (PR #21 merged) |
| [google-maps](connectors/google-maps.json) | platform | Google API key, billed | 2 | adapter built; off until the platform `GOOGLE_MAPS_KEY` is set (503) |
| [maps](connectors/maps.json) | none | none (maps.flisk.si, free) | 3 | live |
| [business](connectors/business.json) | none | none (business.flisk.si, public) | 2 (read only: look at a site, plan of customers) | live (ADR 0178) |
| [pages](connectors/pages.json) | none | none (pages.flisk.si, public) | 2 (read only: check a page, how to publish) | live (ADR 0178) |
| [weather](connectors/weather.json) | none | none (Open-Meteo, free) | 2 | live |
| [ranker](connectors/ranker.json) | none | none (ranker.flisk.si, public) | 3 (read only: trending, list, search) | live (ADR 0113 is Proposed) |
| [citable](connectors/citable.json) | none | none | 1 | live (ADR 0111) |
| [link-preview](connectors/link-preview.json) | none | none (link-preview.flisk.si, public) | 2 (read only: check a link, read a post) | live (ADR 0125, 0173); connectors.flisk.si serves it only after the worker is next deployed |
| [ethics](connectors/ethics.json) | none | none (public) | 2 (read only: check places, read the list) | live (ADR 0174): the list is [ethics/rules.json](ethics/rules.json), and a site checks by itself with [client/ethics.js](client/ethics.js). Only the owner approves a change to the list |
| [ocr](connectors/ocr.json) | none | none | 1 | live (ADR 0111); photo OCR still in chat |
| [voice](connectors/voice.json) | platform | none (public Edge token in the adapter) | 1 | live (ADR 0111) |
| [studio](connectors/studio.json) | none | none | 2 | live (ADR 0111) |
| task mailbox (not a connector) | | | | receive-only mailbox for one task (ADR 0147): code in `worker/src/mailbox.js`, rules by `mail-rules.yml`; on since 2026-12-24 (`MAILBOX_ENABLED` on the Worker, the repository variable `MAILBOX_RULES`); chat does not use it yet. See [PRIVACY.md](PRIVACY.md) |
| alexa, grow | | | | alexa: port deferred; grow: not a connector, stays chat UI (ADR 0111, PR #35) |
| web, search, flisk-services, widget and command parsers | | | | client parsers and widget checks merged (PR #32, ADR 0112); `flisk-services` and the widget adapter not ported |
| [claude-local](connectors/claude-local.json) | local | local pairing (a token made on the person's computer; no Flisk server sees it) | 2 (chat, streamed; code, a coding agent) | description and gate merged here; run by the app, never by the gateway (ADR 0121, which supersedes 0120). chat goes through the flisk-inference bridge on `127.0.0.1`; code is defined here (ADR 0122), and its adapter in flisk-sh/code is a separate change |

**Status key.** *live*: merged to main and needs no provider app or login grant that is missing. *adapter built, provider app not registered*: the code is in place, but the provider's OAuth app or the login connect does not exist yet, so nothing can connect. *adapter built, PR open*: on a branch or open PR, not on main. *not ported*: still in chat, or not started. A merge to main deploys the gateway (`.github/workflows/deploy.yml`).

Apps that show an agent's work can reuse the thread UI in [ui/thread](ui/thread/README.md) ([ADR 0124](docs/adr/0124-shared-thread-ui.md)).

## Two sides of a connector: SVC and user

A connector is one system Flisk integrates with: a third party (Linear, GitHub), a sign-in or model provider, or
a Flisk service or MCP server. Each has an **SVC side**. Some also have a **user side**.

| | SVC side | User side |
| --- | --- | --- |
| What it is | How Flisk itself integrates: provider app, secrets, API client, webhooks, MCP | A person's own connection on top of it |
| Who sets it up | Flisk, once for all products | Each person |
| Credential | On a Flisk server, never in an app or browser | Their grant, in the vault or on their computer |
| Screen | None | Connect, disconnect and on/off |
| By default | On, once set up | Off until they connect |

Linear has both: Flisk's Linear app and API client are the SVC side, and your own connected account is the user side.

Rules:

- A person's request never falls back to Flisk's own account.
- Some user actions are made with a Flisk service secret on the person's behalf (`fleet-computers`). The login
  comes only from a verified token.
- "On" does not mean every action is allowed. A `write` or `spend` requested through the gateway waits for approval
  ([ADR 0005](docs/adr/0005-write-and-spend-need-approval.md)).
- Apps on a person's computer never hold a Flisk server secret.

Where this is going: the catalog format has no `svc` and `user` fields yet (only `kind` and `auth`), and many
systems Flisk uses are not listed here. Shared connector code belongs here. Sign-in code and the app shell do not. This stays
one repo until that makes it hard to work in.

## The ecosystem

Every Flisk product calls the one gateway; the gateway runs each connector's capabilities (`R` read, `W` write, `$` spend: write and spend park for a person's approval). Blue boxes are Flisk products or Flisk-run services, grey ones are third parties. The picture is generated from `connectors/*.json`, so it matches the catalog: [docs/ecosystem.svg](docs/ecosystem.svg) (open it full size), source [docs/ecosystem.dot](docs/ecosystem.dot).

[![The Flisk connector ecosystem: products, the gateway, every connector with its capabilities, and the upstream services](docs/ecosystem.svg)](docs/ecosystem.svg)

After adding or changing a connector file, redraw with `bun docs/ecosystem.mjs` (needs Graphviz `dot`) and commit the `.dot` and `.svg` it writes.

## Gates: a connector is not "done" because its stub tests pass

Stub tests (level 1) prove the code does what its author expected. They do not prove the connector works. `worker/gates/<name>.gate.mjs` runs the levels after that, and prints PASS, FAIL or NOT RUN for each (NOT RUN is never counted as green). Every connector has one: `cd worker && bun run gate:<name>`, or `bun run gates` for all. Results of the run on 2026-12-03 (G7 needs `GATE_APP_TOKEN` and G8 needs `CONNECTORS_GATEWAY` on, so they are NOT RUN everywhere; OAuth and platform-key connectors cannot run their live levels without a grant or key, and say so):

| Connector | Passed | Failed | Not run | Failing levels |
|---|---|---|---|---|
| citable | 5 | 0 | 5 |  |
| claude-local | 2 | 0 | 7 |  |
| commerce | 5 | 0 | 4 |  |
| fleet-computers | 5 | 0 | 4 |  |
| github | 4 | 0 | 4 |  |
| github-app | 5 | 0 | 4 |  |
| google-drive | 5 | 0 | 6 |  |
| google-maps | 5 | 0 | 5 |  |
| host | 5 | 0 | 3 |  |
| link-preview | 7 | 0 | 3 | (run on 2026-12-07) |
| linear | 5 | 0 | 3 |  |
| maps | 8 | 1 | 2 | day_out covers Ljubljana (G3c, a data gap, not a code bug) — 0 places: the nightly Places job in flisk-sh/maps has not built Slovenia yet. day_out itself passes in a built region (G3b, Amsterdam) |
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

<a href="https://mcps.flisk.si/#flisk-connectors"><img width="380" height="200" src="https://mcps.flisk.si/card/flisk-connectors.svg" alt="Flisk Connectors MCP server"></a>

`connectors.flisk.si` is one service that owns every connector: its catalog (these files), its connect flows, its vault and its gateway. `login.flisk.si` is identity only. Apps never see a provider token.

**Adding a connector is one file:** `connectors/<name>.json`, with a `kind` (`oauth`, `user-key`, `platform` or `none`). Add an optional `worker/src/adapters/<name>.js` only for an API that cannot be described in JSON. Every step, with an example: [Adding a connector](docs/adding-a-connector.md).

The design is recorded in the ADRs:

- [0001](docs/adr/0001-connectors-is-a-service.md) connectors.flisk.si is a service
- [0002](docs/adr/0002-connector-kinds.md) connector kinds and where platform keys stay
- [0003](docs/adr/0003-small-gateway-surface.md) three gateway tools instead of merged provider tools
- [0004](docs/adr/0004-reads-really-read.md) reads really read: pinned operations, mutations refused
- [0005](docs/adr/0005-write-and-spend-need-approval.md) write and spend wait for the user's approval
- [0006](docs/adr/0006-app-tokens-fa1.md) app tokens (`fa1`) and where they may go
- [0007](docs/adr/0007-vault-and-refresh.md) vault schema, key per user and connector, refresh, revoke on sign-out
- [0008](docs/adr/0008-embed-widget.md) embed widget: no cookies in the frame, token by postMessage

Privacy: the pages of this service (the landing page, the widget and the agent consent page) use the typeface Flisk Sans. It loads from GitHub (raw.githubusercontent.com, with its stylesheet from flisk.si), so GitHub receives the visitor's IP address.

Not yet: ads, which has no API to describe. Also not yet: the login side of the commerce connect (see below). See [docs/plan.md](docs/plan.md).

## Where connections live

`connectors.flisk.si` (this repo's worker) owns connect flows, the vault and the gateway
([ADR 0001](docs/adr/0001-connectors-is-a-service.md)). `login.flisk.si` owns identity, and still brokers the GitHub
read grant today. Provider keys that are not a person's own sign-in stay in fleet's and host's vaults.

Commerce (Thor) has an adapter and login-brokered connect routes on this side (`POST /connect/commerce/start` and `/done`, PR #33, ADR 0106). The login side (`connect=commerce-storefront`, the return URL and the grant field) is not in this repo and is not verified here. Per Thor's docs, a public Storefront project needs no token (anonymous requests are allowed) and a protected one needs `X-Thor-Storefront-Token`, which is secret. So a public store connects with ids only; how a merchant hands over a protected store's token (a login-hosted form, or a Thor OAuth flow if one exists) is undecided. Nobody is asked for a token in chat; until login can supply the grant a shop stays in preview. The Storefront schema exposes only categories, so the connector treats categories as collections (real collections need the Admin key, which has no vault home). No cart read or line update/remove operation was found in the thor-bff operations we looked at, so only create and add line are described. Unverified: the file has not been checked against Thor's public schema, no live store was contacted, and the REST paths `GET /categories` and `GET /cart/{id}/checkout-url` are guesses (it is open whether `checkoutUrl` comes back from CartCreate and CartAddLine instead, and whether these are login proxy routes rather than Thor routes). `commerce.json`, chat's future `capabilities/commerce.json` and login's `/commerce/` allow list must change together.

GitHub (read only) is built: see [flisk-sh/login](https://github.com/flisk-sh/login). Linear still runs inside `flisk-sh/chat` (its own OAuth app and `linear_tokens` table) and is still to move here.

## A connector login runs (Thor today)

Anything can be a connector. For one with `kind: "oauth"`, the description holds everything provider-specific: the `oauth` block (authorize and token addresses, scope, RFC 8707 `resource`, PKCE, the client document and the redirect), the `mcp` server, and which MCP tools are allowed (`capabilities[].mcpTool` of the read actions). This file is now the source for Thor; the copy in `flisk-sh/login` is legacy and is no longer checked here. This flow uses a public PKCE client, with no client secret. The user approves once on the provider's page; nobody types an id or a token.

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

`check-chat-copy.mjs` runs two cross-repo checks. The Studio comparison checks that chat's `capabilities/studio.json` uses the same origin as `connectors/studio.json` and that every link in chat's copy is served by the Studio adapter; chat can use its own action IDs. The fleet comparison checks `connectors/fleet-computers.json` against chat's `capabilities/fleet.json` (`service: "fleet"` is read as `"fleet-computers"`, and every chat action id must exist in the gateway with the same `http` route). On pushes to `main`, pull requests, and daily runs, `check.yml` checks out `flisk-sh/chat` and sets `CHAT_STUDIO_JSON` and `CHAT_FLEET_JSON` to its copies. A missing copy fails CI. The script does not copy changes.

To compare against a local sibling checkout, run this from the Connectors root.

```sh
CHAT_STUDIO_JSON=../chat/capabilities/studio.json node check-chat-copy.mjs
```

## Check

```bash
node validate.mjs
node --test validate.test.mjs
node check-chat-copy.mjs
```

## License

MIT, see [LICENSE](LICENSE).
