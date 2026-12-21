# 0110. Move fleet-computers from chat to connectors

Status: Accepted

## Context

Chat calls fleet.flisk.si (the sandbox-computer service) directly. Everything below is in the chat repo today.

- Client: `src/fleet.js:7` builds ROUTES from `capabilities/fleet.json` (via `capabilities.generated.js:96-98`). `fleetClient` (`src/fleet.js:15-45`) sends `POST|GET|PUT|DELETE` to `FLEET_URL` (default `https://fleet.flisk.si`, `src/index.js:154`) with `Authorization: Bearer FLEET_SERVICE_SECRET` and `x-on-behalf-of: <login>` (`src/fleet.js:19-20`).
- Calls: `/v1/connections` (GET, `fleet.js:27`), `/v1/connections/{provider}` (PUT with the user's key, `fleet.js:28`), `/v1/pods` (POST, `fleet.js:31`, sends `cpu`, `ram`, `public`, `order`), `/v1/pods/{id}/public` (`fleet.js:33`), `/v1/pods/{id}/run`, `/v1/pods/{id}/files` (`fleet.js:37-43`), `DELETE /v1/pods/{id}` (`fleet.js:43`). Public, unauthenticated `/v1/prices` is read in `src/index.js:96-108` (5-minute cache) and probed in the health route at `src/index.js:457-461`.
- Catalog drift: `capabilities/fleet.json` lacks the `public` and `order` inputs and the share route that `fleet.js:31-33` uses.
- Wiring: `src/index.js:11` imports `fleetClient`; `index.js:293-318` `podTracker` and `cleanPods` write the D1 table `pods` (`schema.sql:65-73`) and call fleet stop; the hourly cron (`wrangler.toml:20`) runs `cleanPods`; `index.js:688` loads connections for the menu; `index.js:864-870` `/api/connect` takes a provider key and forwards it to fleet; `index.js:976-1004` `/api/run` reads connections, passes `providers` as `order`, and builds `computer` from fleet; `src/loop.js:921` calls `computer.start(order)`; `src/share.js:66` calls `computer.share`, and `share.js` rewrites the URL with `friendlyUrl` (`fleet.js:34`); `src/run.js:40-83` starts, writes and stops pods directly; `src/github.js:45` writes a GitHub token into a pod through fleet.
- Browser computer: `src/browserpod.js` runs tasks in the visitor's tab over a WebSocket (`index.js:781-800`). It calls no credentialed API. Its only fleet coupling is the default asset URL `podBase` (`index.js:154`).
- UI: `web/src/Pickers.jsx:171-194`, `Settings.jsx:213-214`, `App.jsx:802,934`, `api.js:83-88`. `src/page.js:13` `PROVIDER_CARDS` (daytona, upstash, e2b, isorun), rendered at `page.js:1622-1639`.
- Phrase parsers: none for fleet. `voice-commands.js:23` and `keymap.js:17` ("computers") only open the picker.
- Tests: `test/fleet-connector.test.js`, `test/fleet-names.test.js`, `test/share.test.js`, `test/review.test.js`, `test/app-tab-computer.test.js`, `test/chat.test.js`.

Why it blocks reuse: Build and Code would each need a copy of `fleet.js`, the `pods` table, the cleanup cron and the provider list, each with its own FLEET_SERVICE_SECRET and pod ledger. Spend could not be approved in one place.

## Decision

Connector: `fleet-computers`, kind `platform`.

Why `platform` and not `user-key`: the user's provider keys (Daytona, Upstash, E2B, Isorun) already live encrypted in fleet, and fleet runs the pods with them. Copying them into the connectors vault would create a second copy that fleet does not read. The only credential connectors holds is the service secret for fleet, with the user identity passed as `x-on-behalf-of`. The connectors vault stores nothing for this connector.

Catalog: `connectors/fleet-computers.json`. Every action has `returnsSecret: false`.

| id | access | http or mcpTool |
|---|---|---|
| `pod_create` | spend | `POST /v1/pods` (inputs: cpu, ram, public, order, provider) |
| `pod_run` | write | `POST /v1/pods/{id}/run` |
| `pod_write_file` | write | `PUT /v1/pods/{id}/files` |
| `pod_read_file` | read | `GET /v1/pods/{id}/files` |
| `pod_share` | write | `POST /v1/pods/{id}/public` |
| `pod_stop` | write | `DELETE /v1/pods/{id}` |
| `pod_list` | read | `GET /v1/pods` |
| `connections` | read | `GET /v1/connections` (names and whether connected, no keys) |
| `providers` | read | `GET /v1/prices` (public: `public: true` in the catalog, so a guest may run it with no sign-in; ids, names and prices) |

Not a catalog action: `PUT /v1/connections/{provider}`. The key is write-only, so it is a connect step in the generic connect flow (`/connect/fleet-computers`), not a model-callable action. The key goes through connectors to fleet and is not stored there.

Adapter: `worker/src/adapters/fleet-computers.js` holds the route table (`fleet.js:7-13`), the `x-on-behalf-of` header, the `cpu: 2, ram: 4, public: true` defaults (`fleet.js:31`), the APP_HOST share-URL rewrite (`fleet.js:34`), the 256 KB per-call check (`loop.js:409`), the 60 s `timeout` on `pod_run`, and the `fleet_pods` ledger (step 2).

Approval model for `pod_create` (decided, see "Approval model" below): `pod_create` is `spend` and `pod_stop` (and every other pod write) is `write`. Each call is its own pending action under ADR 0005. The owner's submit of a task is not an approval. No standing grant is recorded.

Approval model (decided):
- Every `pod_create` waits for a person. The gateway answers 202 with a pending id, and fleet is not called until `POST /api/pending/<id>/approve` runs it once. The window is 10 minutes (ADR 0005).
- Why not a per-task grant: a grant made at submit time lets the model start billed computers the person never saw, and it lets a scheduled or unattended run spend. ADR 0005 says unattended runs cannot spend through the gateway; a grant would undo that. The cost is one approval per computer, which is what a person expects when a computer costs money.
- The pending record stores an approval line (`pending.summary`, migration `0002_pending_summary.sql`). The adapter's `approvalSummary` writes it for `pod_create` (machine size, provider order, public link, cost note: the provider bills while it runs, stop with `pod_stop`), `pod_run` (the command), `pod_write_file` (path and bytes), `pod_share` (port) and `pod_stop`. It is returned in the 202 body as `pending.summary`, so the app shows it with the args before it asks for the yes. A bad request throws 400 before anything is parked.
- The cleanup cron in migration step 2 cannot call `pod_stop` through the gateway, since a stop is a write that needs a person. The cron calls fleet directly from inside the connectors worker (same secret, no gateway path), and that call is not a model action. Step 2 must build this; it is not done here. Update 2026-12-21: the account has no free cron trigger, so the first request of each hour starts the cleanup (`worker/src/fleet-cleanup.js`).

Secrets: FLEET_SERVICE_SECRET moves from chat's Worker secrets to connectors. User provider keys stay in fleet. The GitHub token is not held here; the github connector writes it into a pod through its own adapter.

Phrase parsers: none, and none are added. The model calls `describe` and `call` on the gateway. Fleet has no phrase commands today, and a shared parser would duplicate what the model already does for every connector.

What stays in chat (presentation only):
- `web/src/Pickers.jsx`, `Settings.jsx`, `App.jsx`, `api.js`: the picker, "Fleet auto", the "Open Fleet" link, the "computers" shortcut.
- Brand names and logos (`Brand.jsx`).
- `src/browserpod.js`: the browser computer. It is the loop's transport to the visitor's tab, not a connector, and it holds no credentials. Exception for owner sign-off: if the owner reads "no connector code in chat" strictly, this file moves too.
- `loop.js`: the generic `computer` interface, now implemented by a gateway client.
- Task policy: `share.js` KEEP_DAYS and wakesOnVisit decisions.

## Migration steps

Each step ships on its own. Flags mark where live users could break.

1. Connectors: add `connectors/fleet-computers.json`, `worker/src/adapters/fleet-computers.js`, and the `FLEET_SERVICE_SECRET` secret, equal to fleet's `CHAT_SERVICE_SECRET`. No chat change. Ships dark.
2. Connectors: create table `fleet_pods` (same columns as `schema.sql:65-73`) and an hourly cron that calls `pod_stop` on due rows. Copy live rows from chat's `pods`. FLAG: pods still running in chat must be drained first. Run chat's `cleanPods` until `due = 0`, then copy.
3. Fleet: accept the connectors service caller as well as chat's. Both secrets are valid during the overlap. FLAG: this is a fleet-side change. Do not remove chat's secret until step 7.
4. Chat: add `src/fleet.js` as a thin client to the gateway, behind env `FLEET_VIA_CONNECTORS`. The old path stays as the default. Existing user provider keys stay in fleet, so no user re-enters a key.
5. Chat: switch `run.js`, `share.js`, `github.js` and `loop.js` to the gateway client. Turn off chat's cron `cleanPods` before enabling the flag. FLAG: while both are on, a pod could be stopped twice or leaked. Run them in one flag flip, not two.
6. Chat: `/api/connect` forwards to the gateway connect flow. The provider cards come from the `providers` action, and `PROVIDER_CARDS` is deleted. FLAG: cached web clients still POST `/api/connect`. Keep the route as a shim for one release.
7. Chat: remove `FLEET_URL` and `FLEET_SERVICE_SECRET` from `wrangler.toml` and secrets. Set `BROWSER_POD_URL` explicitly. Delete `index.js` `loadFleetNames`, `podTracker`, `cleanPods`, `podBase` fallback. Drop chat's `pods` table after a week.
8. OAuth redirect URIs: none. This connector uses an API key, not OAuth, so nothing to re-register.

## Consequences

Risks:
- Spend without approval: resolved. `pod_create` is spend and every call waits for a person (Approval model). No grant exists to build or to expire.
- The approval line is generated from the args the person sees; the summary is not a price quote. Live prices come from the `providers` action.
- Extra hop per pod call. Budget against `CALL_MS` (`browserpod.js:10`) and the 60 s `pod_run` timeout.
- Catalog drift: step 1 builds the catalog from `fleet.js`, not from the old JSON.
- Double ledger during overlap (step 5).

Deleted from chat at the end: `src/fleet.js`, `capabilities/fleet.json`, the fleet entry in `capabilities.generated.js`, `test/fleet-connector.test.js`, `test/fleet-names.test.js`, `index.js` (`loadFleetNames`, `podTracker`, `cleanPods`, `podBase` fleet default, health probe), `page.js` `PROVIDER_CARDS`, and `schema.sql` table `pods` after the copy.

Changed in chat, not deleted: `src/run.js`, `src/share.js`, `src/loop.js` (computer wiring), `src/github.js`, the `/api/run`, `/api/connect`, `/api/connections` and health routes in `src/index.js`, and the `web/src` picker and settings files.

Tests to add in connectors:
- `test/fleet-computers.test.js`: route table, `x-on-behalf-of`, `pod_create` defaults, friendlyUrl rewrite, 256 KB check, `pod_run` timeout.
- `pod_create` without an approved grant returns a pending-action response and calls fleet 0 times.
- The `fleet_pods` cleanup succeeds on 200, 404 and 410, and keeps the row otherwise.
- `connections` and `providers` never return keys.
Chat tests swap the fleet stub for a gateway stub; `test/browserpod.test.js` stays.

Done in connectors (branch `claude/connectors-fleet-approval-0110`): the adapter, the catalog access levels (`pod_create` spend, pod writes write), the approval line on the pending record, and tests for both. Not done: migration steps 2 to 8 in chat and fleet.

Open for the owner: (2) whether `browserpod.js` moves, (3) whether fleet accepts a second service caller or must be re-keyed. (1) is decided above.
