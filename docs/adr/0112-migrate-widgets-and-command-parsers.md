# 0112. Move widgets-and-command-parsers from chat to connectors

Status: Accepted

## Context

What the code does today (chat checkout, read only):

- **Widgets** are one registry, `WIDGETS` in `src/widgets.js:238-275`, with six entries: `web`, `weather`, `chart`, `services`, `dayout`, `grow`. Each entry has `clean()` (validation of the model's JSON, `widgets.js:68-74, 113-126, 150-162`) and `run()`.
  - `weather`: Open-Meteo geocoding then forecast, keyless (`widgets.js:35-66`, URLs at lines 36 and 40).
  - `web`: fetches any public http(s) URL, follows up to 5 redirects with a private-address check on every hop (`widgets.js:197-233`).
  - `dayout`: calls `https://maps.flisk.si/api/dayout` through the `MAPS` service binding (`widgets.js:148, 163-172`; binding in `wrangler.toml:47`).
  - `grow`: calls `citable.flisk.si/api/check` through the `CITABLE` binding (`widgets.js:109, 127-138`; binding `wrangler.toml:42`). The emails are written by the model and are only drafts.
  - `services`: runs `flisk status --json` on the user's Linux computer through `computer.run(podId, ...)` (`widgets.js:79-102`). This is not a third-party API.
  - `chart`: no network call; it only validates model data (`widgets.js:68-74`).
- **Wiring**: the model prompt lists widgets through `widgetPrompt()` (`src/prompt.js:8, 67`). The task loop validates, runs and emits them (`src/loop.js:6, 709, 728, 876`). The server passes the `citable` and `maps` bindings into the task (`src/index.js:1011`). Two separate draw registries render the result: `WIDGET_DRAW` in `src/page.js:697-794` and `WIDGETS` in `web/src/Cards.jsx:177-180`.
- **Command parsers**: nine phrase parsers, `src/plugin-{commerce,gdrive,github,linear,maps,notion,search,slack,weather}.js`. Each copies the same `POLITE` and `words()` helpers. They are wired by `PARSERS` in `web/src/connector-commands.js:5-17` and used in `web/src/App.jsx:40, 610-616`. Ready connectors run on the server through `POST /api/connector` (`src/index.js:846-852`) and `runConnector` (`src/connectors.js:476-490`). Coming-soon connectors get a fixed "not connected" text.
- **Auth and storage**: the widgets use no keys, tokens or D1 tables. The parsers hold no secrets. The only secrets nearby belong to GitHub and Linear (`src/connectors.js:289-358`, table `linear_tokens`, sealed with `KEY_SECRET`). They are out of scope for this ADR.

Why it blocks Build and Code: a Build or Code app cannot reuse the weather, maps, web reader, citable check or the typed commands without importing chat code. The parsers, the card validators and the server calls are all inside chat.

## Decision

Connectors (one catalog JSON each in `flisk-sh/connectors/connectors/`):

| Connector | kind | Actions (id, access, transport) |
|---|---|---|
| `weather` | none | `forecast` read, adapter (geocode, then forecast; args `place`, `units`) |
| `maps` | none | `dayout` read, http `maps.flisk.si/api/dayout` via MAPS binding; `find_place` read, mcpTool `maps.find_place`; `directions` read, mcpTool `maps.directions` |
| `citable` | none | `check` read, http `citable.flisk.si/api/check?url=` via CITABLE binding |
| `web` | none | `read` read, adapter (public URL, per-hop private-address check, RSS/Atom or text) |
| `search` | none | `web` read, mcpTool `search_web` on `search.flisk.si/mcp` |
| `flisk-services` | platform | `status` read, adapter (runs the pod command `SERVICES_CMD`, returns the parsed JSON) |

- `returnsSecret` is false for all of them. No `spend` or `write` actions. Nothing here needs the vault, because every upstream is public or keyless.
- `grow` has no connector action of its own beyond `citable.check`. Its card is presentation, and the model supplies its text.
- `chart` has no connector. It is pure presentation of model data.

Adapter: `worker/src/adapters/widgets-and-command-parsers.js` holds only the odd-API logic: the two-step Open-Meteo call, the `web` redirect and SSRF guard (`widgets.js:197-221`), the RSS/Atom extraction (`widgets.js:223-230`), the `dayout` date rule of 0 to 60 days from today (`widgets.js:153-156`), and the `services` shell command with its JSON parse (`widgets.js:79-92`). Plain HTTP and MCP actions use the generic transport, not the adapter.

Parsers: they move to `connectors/client/<name>.js`, one per connector (`weather`, `maps`, `search`, `github`, `linear`, `slack`, `notion`, `gdrive`, `commerce`), with a shared `connectors/client/words.js` for `POLITE` and `words()`. Each app imports the package. Chose this over a model-only `describe`/`call` path because the parsers guarantee that a typed command never reaches the model. A coming-soon connector therefore always gets the fixed "not connected" answer, and no tokens are spent. The model still uses `describe`/`call` for everything else.

What stays in chat: the card renderers (`WIDGET_DRAW`, `Cards.jsx` `WIDGETS`) and the `toConnector` UI in `App.jsx:610-618`. Chat calls `POST /api/call {connector, action, args}` and renders `{type:'widget', kind, data}`. Chat keeps the loop policy: `MAX_WEB_READS`, de-duplication and parallel-batch rules (`loop.js:709-735`). Those limit one chat request and are not connector behaviour.

Secrets: none in this integration. The `flisk-services` action reaches the pod through a platform binding, and the pod token stays in chat's pod service.

## Migration steps

Each step ships alone. Steps 2 to 7 are behind a per-widget flag `CHAT_GATEWAY_<KIND>` (default off), so chat can fall back to the local code.

1. Connectors repo only: add the six catalog JSON files, the adapter, and `connectors/client/*`. Chat is not changed. Nothing live breaks.
2. `weather`: chat calls the gateway for `weather`, keeping the `summary` text byte-identical (`widgets.js:65`), because the model copies the 7-day table from it.
3. `citable` and `grow`: the connectors worker gets a `CITABLE` service binding (same zone, so a public fetch fails). Until then `grow` stays on the local path.
4. `maps` and `search`: the connectors worker gets a `MAPS` binding. Flag: `connectors.js:110` reads `env.MAPS_URL`; keep it as the fallback during rollout.
5. `web`: move the SSRF checks with their tests (`isPrivateHost` at `widgets.js:197-204`). Flag: any loosened check here is a security regression, so the move is reviewed as such.
6. `flisk-services`: needs pod access from connectors. Keep it in chat until that binding is approved. Flag: this step is the only one that touches a running user computer.
7. Parsers: chat imports `@flisk-sh/connectors-client` and reads the connector list from the gateway, not `plugins/catalog.json`. Flag: the Plugins screen's "Connectors" group changes source, so check the coming-soon list renders the same.
8. Delete the chat copies (step 8 runs only after 2 to 7 are green on production for one week).

Live-user risk: the OAuth redirect URIs and the `linear_tokens` table are not touched by this ADR. They are moved only by the GitHub and Linear connector ADRs. Do not move the Linear callback `${origin}/connect/linear/callback` (`connectors.js:319`) here, or the registered redirect breaks.

## Consequences

- Risk: the summary strings are the model's source of truth for numbers. Any change to them changes what the model says.
- Risk: service bindings do not cross the public address of a same-zone Worker, so `citable` and `maps` need bindings in the connectors worker before they can run there.
- Risk: the `web` reader's SSRF check is the highest-impact code in the move.
- Risk: the parser package is shared, so a parser change affects Build and Code at once.
- Deleted from chat at step 8: `src/widgets.js`, `src/capabilities.generated.js` (generated from `capabilities/*.json`; the source moves to connectors), `src/plugin-commerce.js`, `src/plugin-gdrive.js`, `src/plugin-github.js`, `src/plugin-linear.js`, `src/plugin-maps.js`, `src/plugin-notion.js`, `src/plugin-search.js`, `src/plugin-slack.js`, `src/plugin-weather.js`, `web/src/connector-commands.js`, and the `WIDGET_DRAW` block in `src/page.js:697-794`. Also `plugins/catalog.json` "Connectors" group. Chat keeps `Cards.jsx` and `App.jsx`.
- Before deleting, grep `test/` for imports of these files and move those tests with the code.
- Tests to add in connectors: `weather` with mocked Open-Meteo, including the 7-day summary string; `dayout` date and age clamp; `web` redirect and private-host cases (IPv4 ranges, IPv6 literals, `.local`); `chart` and `grow` validation; every parser's accept and reject cases copied from the old files; contract test that each catalog action's args match the `clean()` output.
