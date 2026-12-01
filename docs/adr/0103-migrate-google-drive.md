# 0103. Move google-drive from chat to connectors

Status: Accepted

## Context

What the code does today: nothing live. Google Drive is a "coming soon" connector in chat.

- `plugins/catalog.json:468-477` lists `google-drive`, group "Connectors", `status: "soon"`, `owner: "third-party"`, voice phrase "open my drive".
- `src/plugin-gdrive.js:17-42` is a word-matching parser. It returns `{cmd:'open-drive'}` (line 23), `{cmd:'search-drive', query}` (line 37) or `{cmd:'open-file', target}` (line 41). It makes no network call.
- `web/src/connector-commands.js:7` imports it, `:17` registers it in `PARSERS`, `:19-20` filters `CONNECTORS`/`SOON_CONNECTORS`, `:23-31` `parseConnectorCommand` returns `live: false` for Drive, and `:33` `connectorReply` returns the static "not connected to Flisk Chat yet" text.
- `web/src/App.jsx:609-617` (`toConnector`) shows that static text for soon connectors. It is called at `:691` and `:713`.
- The server never runs Drive. `src/connectors.js:476-490` (`runConnector`) dispatches search, maps, weather, github, linear and commerce only. `src/index.js:846-850` (`/api/connector`) has no Drive branch. The only importers of `src/plugin-gdrive.js` are `web/src/connector-commands.js:7` and its test.
- No Drive auth or storage exists. `schema.sql` has `github_tokens` (:77), `linear_tokens` (:86) and `connector_grants` (:149), but no Drive table and no Drive writer. `connector_grants` is generic and keyed by `(login, connector)`, so it may hold a `google-drive` row from a login grant. Verify this in prod D1 before any drop.
- The model is told about Drive: `src/prompt.js:38` says chat is "not connected to Slack, Google Drive or Notion".
- Copy and tests pin the state: `web/src/Settings.jsx:183`, `test/connector-commands.test.js:7,12,20,64`, `test/plugin-gdrive.test.js`.

Why it blocks Build and Code reuse: the parser, the catalog row, the `PARSERS` entry and the prompt line are chat code. Build and Code would have to copy them to offer Drive. A second copy of the phrase rules would drift, and Drive would never be reachable from a non-chat app through the gateway.

## Decision

Connector: `google-drive`, kind `oauth`. The file is `connectors/google-drive.json` in flisk-sh/connectors.

Catalog actions (`capabilities` access, all `read`; `returnsSecret: false`):

| action | access | implementation | args |
|---|---|---|---|
| `search_files` | read | http `GET https://www.googleapis.com/drive/v3/files` with `q`, `fields`, `pageSize=10`, Bearer token | `query` |
| `open_file` | read | http, same endpoint, match on `name`, returns `webViewLink` only | `name` |
| `open_drive` | read | no http. Returns the fixed URL `https://drive.google.com/drive/my-drive` | none |

Each action gets an `mcpTool` name: `google_drive_search_files`, `google_drive_open_file`, `google_drive_open_drive`. No write or spend capability in scope, so no pending action is needed.

Adapter: `worker/src/adapters/google-drive.js` is needed for these reasons only:
- Drive's `q` language. Escape `\` and `'` in user text before building `name = '...'` or `fullText contains '...'`.
- Map a Drive file to `{id, name, mimeType, url, modifiedTime}`.
- Map errors: 401 triggers one refresh and a retry, 403 `insufficient_scope` triggers a reconnect, 429 backs off.

The generic connect flow handles authorize, code exchange and refresh. Authorize URL `https://accounts.google.com/o/oauth2/v2/auth`, token URL `https://oauth2.googleapis.com/token`. Scope: `https://www.googleapis.com/auth/drive.metadata.readonly`. Check whether Google treats this scope as restricted and needs app verification before launch.

Secrets:
- User OAuth tokens (access and refresh) go in the connectors vault, a D1 table sealed with HKDF keyed per user plus connector.
- The Google OAuth client secret is an app secret. It stays in the connectors Worker env and never enters the vault or chat.
- `open_drive` makes no call and needs no token.

Phrase parsers: replaced by the model calling the gateway (`describe` then `call`), not ported to `connectors/client/google-drive.js`. Reasons:
- The parser has no live path. Its only effect today is a static reply, so there is nothing to keep working.
- The rules are English word lists. Porting them would give Build and Code the same brittle phrase matching and a second copy to maintain.
- The gateway's `describe` output carries the same routing, and `call` returns structured results, which meets the "never pretend" goal. The gateway enforces the connection; the model only chooses an action.

What stays in chat: presentation only. Chat calls the gateway with an `fa1` app token minted server-side and renders the result as text or a file-list card. Chat never calls Google and holds no Drive token. The prompt line at `src/prompt.js:38` changes to say that Drive is available through the connectors tool.

## Migration steps

Each step ships alone. Steps 1 to 3 change no live behavior.

1. Connectors repo: add `connectors/google-drive.json` with `status: "soon"`, the adapter and the connect route. Gate the connector behind `GDRIVE_ENABLED`, default off. Register the redirect URI `https://connectors.flisk.si/oauth/google-drive/callback` in the Google Cloud console and keep the old chat host out of it. Flag: no users yet, so no token risk.
2. Connectors repo: enable the gateway actions in staging with a test Google account. Run `describe` and `call` against the vault. Flag: real Google scope verification must be done before production.
3. Chat: add a gateway client (fa1 mint, `POST /api/call` and `POST /mcp`) used only when the connector is enabled. Nothing calls it yet. Flag: the fa1 shared secret is new config in chat.
4. Chat: route Drive to the model. Change `src/prompt.js:38` to name the connectors tool, not "not connected", and remove the `google-drive` entry from `web/src/connector-commands.js` `PARSERS`. Keep `parseConnectorCommand` for the remaining chat-local connectors until they move too. Flag: users who typed "open my drive" today get a model answer instead of the static text. This is intended.
5. Chat: remove the Drive row from `plugins/catalog.json` once the picker reads the Connectors group from connectors. Until then keep the row but mark it as served by connectors. Flag: the picker and Settings copy change (`web/src/Settings.jsx:183`).
6. Turn `GDRIVE_ENABLED` on in production after Google verification. Chat's Settings gets a Connect button that opens the connectors connect URL. Flag: OAuth redirect URI must be live before this step.
7. Delete the chat files listed under Consequences. Confirm `connector_grants` has no `google-drive` rows in prod first, then drop them.

## Consequences

Risks:
- Google OAuth verification may delay step 6. Users cannot connect until it passes.
- A Drive token stored in the connectors vault adds a second place to revoke (`forgetAllConnectorGrants` covers chat sign-out only).
- Model-led routing can call Drive when the user did not ask for it. The `describe` description must be precise.
- `connector_grants` may already hold Drive rows. Check before drop.

Deleted from chat at the end (step 7):
- `src/plugin-gdrive.js`
- `test/plugin-gdrive.test.js`
- the `google-drive` line in `web/src/connector-commands.js` (import at :7, `PARSERS` entry at :17)
- the `google-drive` row in `plugins/catalog.json` (:468-477)
- the Drive wording in `src/prompt.js:38`, `web/src/Settings.jsx:183`, `web/src/App.jsx:608`
- the Drive assertions in `test/connector-commands.test.js` (lines 7, 12, 20, 64)

Tests to add in connectors:
- Catalog: `connectors/google-drive.json` validates, every action has `access` and either `http` or `mcpTool`, and `returnsSecret` is false.
- Adapter: `q` escaping for `'` and `\`, file mapping, 401 refresh-then-retry, 403 insufficient-scope.
- Gateway: `call` without a connection returns "not connected", `write`/`spend` is refused without approval (not exercised by Drive but covered by the generic test).
- Vault: user token sealed per user and per connector, a different user cannot open it.
- `open_drive` returns the URL and never reads the vault.

Tests to add in chat: the gateway client sends an `fa1` header and renders a file-list result; the Drive parser tests are deleted with the file.
