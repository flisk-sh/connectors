# 0107. Move maps from chat to connectors

Status: Accepted

## Context

What chat does today for maps (paths are in the chat checkout, read only):

- Service: maps.flisk.si. Two entry points, both public and keyless (`capabilities/maps.json:3`, `auth: "none"`).
  - JSON-RPC MCP over HTTP at `https://maps.flisk.si/mcp`, tools `get_directions` and `find_place` (`src/connectors.js:54-75` `mcpCall`, `src/connectors.js:109-140` `runMaps`).
  - REST `GET /api/dayout` for the Day out widget (`src/widgets.js:148`, `163-191`).
- Phrase parser: `parseMapsCommand` in `src/plugin-maps.js:25-57`. Commands: "directions from A to B [by bike]", "find place X", "show X on the map". Word-based, no regex backtracking.
- Server dispatch: `runConnector` routes `id: 'maps'` at `src/connectors.js:481`. The page calls it through `POST /api/connector` (`src/index.js:846-850`), limited by the shared `connector` quota (`src/limits.js:23`). Guests may use it.
- Browser side: `web/src/connector-commands.js:10,17` imports the parser from `src/plugin-maps.js` and runs it in the page before calling the server.
- Model side: Day out is widget `dayout` (`src/widgets.js:265` prompt, `clean: dayoutClean` at `150-162`, `run: dayout`). `loop.js:736,896,962` pass the `maps` service binding into widgets. `src/index.js:1011` builds that binding from `env.MAPS`.
- Wiring: `wrangler.toml:45-49` binds `MAPS` to service `flisk-maps`. The widget comment at `src/widgets.js:171` says a public fetch to maps.flisk.si fails from a Worker on the same zone, so the binding is required.
- Catalog and UI: `plugins/catalog.json:528-538` (status ready, voice examples), `web/src/Settings.jsx:186` (hardcoded row), `web/src/PlusMenu.jsx:86` and `web/src/plus-starters.js:8` (starter chip), `web/src/Cards.jsx:158-172` (DayOut card), i18n strings in `src/i18n*.js`.

Why it blocks reuse: Build and Code cannot call directions, place search or Day out without copying this code, and the parser, the route-step shortening (`src/connectors.js:118-133`) and the Day out clean-up (`src/widgets.js:150-162`) exist only in chat. Maps has no user token, so the only chat-owned state is the quota and the service binding.

## Decision

Connector: `maps`, kind **`none`**. It needs no account, no user token and no platform secret. Nothing goes in the vault. If maps.flisk.si later requires a key, that key is a platform key in the connectors Worker's own secret store, never in chat.

Catalog: `connectors/maps.json` with these actions, all `access: "read"`:

| action | transport | source of truth |
|---|---|---|
| `directions` | `mcpTool: get_directions` `{from, to, profile}`; `from`/`to` accept place names or `lon,lat` | `connectors.js:109-120`, `capabilities/maps.json:39-51` |
| `find_place` | `mcpTool: find_place` `{q}` | `connectors.js:134` (not yet in `capabilities/maps.json`; add it) |
| `day_out` | `http: GET /api/dayout` with `near, date, adults, kids, km, want, indoor` | `widgets.js:163-184`, `capabilities/maps.json:8-38` (add `indoor`) |
| `weather_day` | `http: GET /api/weather` | listed in `capabilities/maps.json:52-63`, has no caller in chat. Verify the endpoint exists on maps.flisk.si; drop it if not. Chat weather is Open-Meteo (`connectors.js:143-185`), a different connector. |

`worker/src/adapters/maps.js` is thin. It holds three things and no provider logic:

1. Transport: the base URL is `MAPS_URL` (default `https://maps.flisk.si`). When the MAPS service binding is present it carries the request, in place of the public fetch. It is the same binding rule as `widgets.js:171`.
2. MCP JSON-RPC `tools/call` with a JSON or `text/event-stream` answer, a 12 s timeout. This is `mcpCall`, which search also uses, so search's copy moves here too.
3. `day_out` response normalisation: `places[]` into `{name, kind, km, facts, town, hours, web, map_url}` and only `https://maps.flisk.si/` map links (`widgets.js:179-184`).

Phrase parsers: they move to `connectors/client/maps.js` as a shared client package that Chat, Build and Code import. They are not replaced by model calls. Reasons: a directions or find-place command must work for guests with no model call and no tokens (today's path, `connectors.js:478-482`). The parser is deterministic and already tested (`test/plugin-maps.test.js`). Free-form questions still reach the model, which uses the gateway's `describe`/`call` tools. The client package also holds `formatDirections`, which is the route-step shortening from `connectors.js:118-133`. It returns structured steps. Markdown rendering stays in each app.

What stays in chat (presentation only): the DayOut card (`web/src/Cards.jsx:158-172`), the markdown rendering of directions and place lists, the starter chip and PlusMenu entry, the Settings row (changed to read the catalog, not a hardcoded string), and the i18n strings. Chat calls `POST /api/call {connector:"maps", action, args}` on the gateway. It does not hold a maps URL or any parser.

## Migration steps

Each step ships alone. Steps 1 and 2 change nothing for users.

1. **Connectors: catalog and adapter.** Add `connectors/maps.json` and `worker/src/adapters/maps.js`. Add `MAPS` to the connectors `wrangler.toml` as service `flisk-maps`. Test through the gateway only. No chat change.
   Done in the connectors repo (this change): `wrangler.toml` binds `MAPS` to service `flisk-maps` (the same name chat uses). `maps.js` sends every request through `env.MAPS.fetch` when the binding is present, and falls back to the gateway's fetch to `MAPS_URL` or `https://maps.flisk.si` when it is not. The gateway's `platformEnvOf` now passes a listed service binding (an object with `fetch`) as well as listed strings, so the adapter sees `MAPS`. `maps.json` lists `MAPS` in `platformEnv`. Tests cover both branches. The gateway rate limit on maps calls per IP and per app is done (`worker/src/gateway.js`, `rateLimitFor`). Still open: deploy, and the MAPS binding startup check from the risks below.
2. **Connectors: client package.** Add `connectors/client/maps.js` with `parseMapsCommand` (copied from `src/plugin-maps.js`), `formatDirections`, and a `dayoutClean` port. Publish it with a pinned version. No chat change.
3. **Chat: server proxy behind a flag.** In `src/index.js:846-850`, when `CONNECTORS_MAPS=1` and `id === 'maps'`, call the gateway instead of `runConnector`. Keep the request and response shape the page already uses, so cached clients keep working. Keep the `overQuota(env, 'connector')` check in chat until the gateway has its own quota. Flag: a guest must be able to call the gateway. Confirm the anonymous `fa1` token path before the flag goes on.
4. **Staging, then production.** Turn `CONNECTORS_MAPS=1` on. Watch `maps` errors in `/api/connector`. Rollback is flipping the flag. There are no stored tokens, no D1 rows and no OAuth redirect URIs for maps, so nothing needs re-authorising.
5. **Chat: Day out through the gateway.** Change `WIDGETS.dayout.run` (`src/widgets.js:163`) to call `day_out`. Keep `widgetPrompt()` text (`widgets.js:265`) working: generate it from the catalog `input` block, or pin it with a test. Flag: if the model's JSON fields (`near, date, adults, kids, km, want, indoor`) drift from the catalog, the widget silently stops. Add a contract test before the switch.
6. **Chat: parser and catalog from the package.** Point `web/src/connector-commands.js:10,17` at the client package and replace the `plugins/catalog.json:528-538` entry and `web/src/Settings.jsx:186` with a catalog read. Flag: the Settings row text and starter chips must match the catalog voice examples.
7. **Chat: delete.** Remove the flag and the fallback path. Remove `env.MAPS` from `src/index.js:1011`, the `maps` parameter in `src/loop.js:736,896,962` and `src/widgets.js`, and the `wrangler.toml:45-49` binding. Chat must not hold a service binding to `flisk-maps` after this.

## Consequences

Risks:
- maps.flisk.si has no auth. The gateway rate limit on `maps` calls per IP and per app is done (defaults 30 and 120 per minute; `MAPS_RATE_PER_IP_PER_MIN`, `MAPS_RATE_PER_APP_PER_MIN`, see `worker/README.md`).
- If the connectors Worker lacks the `MAPS` binding, the fetch fails silently into a public-fetch error. Startup check: not done. The Worker has no check at start; the missing binding shows up only as a failed fetch.
- `find_place` and `weather_day` are not in `capabilities/maps.json`. Any MCP tool shape change breaks chat and apps at once.
- The client package is a second copy of the parser until every app pins the same version. Pin it.
- Guest use depends on anonymous gateway calls. Done: a guest may run reads of kind `none` connectors (`guestMayRun` in `worker/src/gateway.js`), so guest maps calls succeed.

Deleted from chat at step 7:
- `src/plugin-maps.js`
- `capabilities/maps.json`
- `plugins/catalog.json` maps entry (lines 528-538)
- `src/connectors.js`: `runMaps` (109-141) and the `maps` dispatch (line 481)
- `src/widgets.js`: `DAYOUT_URL`, `INTERESTS`, `dayoutClean`, `dayout` (148-191) and the `dayout` entry in `WIDGETS` (265-268)
- `src/index.js:1011` `maps:` argument; `src/loop.js` `maps` context (736, 896, 962)
- `wrangler.toml:45-49` `MAPS` binding
- `web/src/connector-commands.js`: maps parser import and entry (10, 17)
- `web/src/Settings.jsx:186` hardcoded maps row

Kept in chat: `web/src/Cards.jsx` DayOut card, `web/src/PlusMenu.jsx:86`, `web/src/plus-starters.js:8`, and the i18n strings for them. `mcpCall` is removed from `src/connectors.js` only after search moves too.

Tests to add:
- Connectors: `connectors/maps.json` validates against the catalog schema (every action has `access` and `mcpTool` or `http`).
- Connectors adapter: MCP answer as JSON and as SSE; timeout; `MAPS` binding preferred over `MAPS_URL`; `day_out` drops non-maps.flisk.si links.
- Connectors client: port `test/plugin-maps.test.js` to the package; add `formatDirections` cases for the 12-step and long-route thinning (`connectors.js:118-133`).
- Connectors gateway: anonymous `maps` call succeeds; a `maps` call with a bad `fa1` token fails.
- Chat: `test/connector-route.test.js` with the flag on and off for `id: "maps"`; `test/connector-commands.test.js` imports the package; `test/widgets.test.js` Day out case goes through the gateway mock; a contract test that `widgetPrompt()` fields equal the catalog `day_out` input.
- Chat: `test/menu-starters.test.js` and `test/search-link.test.js` still pass after the parser moves.
