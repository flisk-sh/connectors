# 0105. Move slack from chat to connectors

Status: Accepted

## Context

What the chat repo has for Slack today:

- `src/plugin-slack.js:17` `parseSlackCommand(text)` is a regex phrase parser. It returns `{cmd:'post-message', channel, message}` for "post/send ... to slack [#channel]" (`:22-35`, `:34`) and `{cmd:'search-slack', query}` for "search/check slack for ..." (`:37-41`, `:40`). It calls no API and holds no key.
- `web/src/connector-commands.js:13` imports it, `:17` registers it as `PARSERS.slack`. `parseConnectorCommand` (`:23-31`) matches it against `plugins/catalog.json`.
- `plugins/catalog.json:498-507` lists `slack` with `"status": "soon"`, `"owner": "third-party"`, and voice phrase `"post to slack"`.
- Because the status is `soon`, `web/src/App.jsx:608-621` (`toConnector`, parse call at `:610`) never calls the server. It shows `connectorReply` (`connector-commands.js:33`): "Slack is not connected to Flisk Chat yet, so nothing was sent or read."
- `src/connectors.js:476-490` `runConnector` has no `slack` branch. It falls through to "That connector is not available." `src/index.js:846-852` (`/api/connector`) therefore never reaches Slack.
- `src/prompt.js:38` tells the model that chat is not connected to Slack and must never offer to post or read there.
- `web/src/Settings.jsx:183` and `docs/connectors.md:28` mention Slack as "coming soon".
- No Slack OAuth route, token table, or secret exists in chat. `schema.sql` has `github_tokens` (`:77`) and `linear_tokens` (`:86`) only.

Why it blocks reuse: the grammar ("post X to slack #y", "search slack for Z") and the reply copy live in chat. Build and Code cannot use them. The parser also sits in the shared bundle: `test/app-page.test.js:73` budgets the JS size and notes the Slack parser adds 0.6 KB.

## Decision

Connector: `slack`, kind `oauth` (Slack OAuth v2). The user's token is stored in the connectors vault. Slack's OAuth client id and secret are platform values in the connectors Worker env (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`). Chat never holds them.

Catalog file: `connectors/slack.json` with `"kind": "oauth"` and capabilities:

| action | access | transport | returnsSecret |
|---|---|---|---|
| `search_messages` | read | http `GET https://slack.com/api/search.messages` (user token, `search:read`) | false |
| `list_channels` | read | http `GET https://slack.com/api/conversations.list` | false |
| `post_message` | write | http `POST https://slack.com/api/chat.postMessage` | false |

`post_message` needs an approved pending action in the gateway before it runs. Slack has no spend capability.

`worker/src/adapters/slack.js` holds only what the generic path cannot do:
- Slack returns HTTP 200 with `{ok:false, error}`. Map that to a connector error. Do not pass it through as success.
- Resolve `#name` to a channel id through `conversations.list`, with cursor pagination and a short cache. `post_message` takes the id.
- On HTTP 429, honour `Retry-After`.
- `search.messages` needs a user token (`xoxp-`), not the bot token. The adapter rejects a bot token for it.

Where the token lives: the vault (D1, HKDF per user plus connector), like every other user token. No Slack key goes to the chat repo or to Build/Code.

What stays in chat: presentation only. Chat renders the gateway's markdown answer, shows the pending-action approval card for `post_message`, and calls `POST /api/call` (or MCP `call`) with `{connector:'slack', action, args}`.

Phrase parsers: replace, do not move. `plugin-slack.js` becomes a model-driven flow. The model calls the gateway's `describe` for `slack`, then `call`. Reasons:
1. No live backend exists, so the parser has no working behaviour to keep.
2. The write-safety that the parser's determinism would give is already enforced by the gateway's pending-action gate.
3. A shared `connectors/client/slack.js` would be a second grammar that Build and Code must also keep in sync with the catalog voice list. The model reads the catalog through `describe` and needs no copy.

The `voice` list in `connectors/slack.json` stays as a hint for `describe` only.

## Migration steps

Each step ships on its own.

1. **Connectors repo: catalog and adapter, disabled.** Add `connectors/slack.json` and `worker/src/adapters/slack.js`. Gate the connect route behind `SLACK_ENABLED` (off). No user can connect, so nothing changes for anyone.
2. **Register the Slack app.** Add redirect URI `https://connectors.flisk.si/oauth/slack/callback`. Chat has no Slack redirect to re-register, so no live user is affected. Set `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET` as Worker secrets.
3. **Connectors: enable the connect flow.** Flip `SLACK_ENABLED` for staff. Verify `describe`, `search_messages`, `list_channels`, and `post_message` (approval required) against a test workspace.
4. **Chat: read the catalog from connectors.** `web/src/Plugins.jsx` currently reads `plugins/catalog.json`. Switch it to the connectors catalog endpoint. Keep Slack as `soon` until step 5. Flag: if the connectors Worker is down, fall back to the cached list so Plugins still renders.
5. **Chat: route Slack through the gateway.** Delete `PARSERS.slack` and the import in `web/src/connector-commands.js:13` and `:17`. Change `src/prompt.js:38` to say Slack is available through the connectors gateway. Change the `Settings.jsx:183` and `docs/connectors.md:28` copy. Flag: live users see the new Slack flow only after the flag from step 3 is on. Until then, the gateway returns `not_connected` and the model says so.
6. **Chat: delete the Slack code.** Remove `src/plugin-slack.js`, `test/plugin-slack.test.js`, and the `slack` entry in `plugins/catalog.json` (`:498-507`), once step 4 reads the connectors catalog. Flag: none, since no Slack token exists in chat.

## Consequences

Risks:
- Removing the deterministic path means Slack requests now go through a model. A misread channel name could post to the wrong place. The mitigation is the approval card, which shows the resolved channel id and text before `post_message` runs.
- Slack's `ok:false` HTTP 200 responses are easy to miss. Adapter tests must cover them.
- `search.messages` needs a user token. A user who connects with a bot-only install gets a clear error, not an empty list.
- Step 4 adds a runtime dependency from Plugins to connectors. A stale cache can show Slack as `soon` after step 3.

Deleted from chat at the end (step 6):
- `src/plugin-slack.js`
- `test/plugin-slack.test.js`
- `plugins/catalog.json` entry `slack` (`:498-507`)

Edited in chat (steps 4-5):
- `web/src/connector-commands.js` (remove the import at `:13`, the `slack` key in `PARSERS` at `:17`)
- `src/prompt.js:38`
- `web/src/Settings.jsx:183`
- `docs/connectors.md:28`
- `test/connector-commands.test.js` (lines 7, 12, 18, 36-37, 64 are Slack-specific; update the expected lists)
- `test/app-page.test.js:73` (the JS budget note; the bundle shrinks by about 0.6 KB)

Tests to add in connectors:
- `describe` returns the three actions with the correct access values.
- `post_message` without an approved pending action is refused.
- Adapter: `ok:false` maps to an error; `#name` resolves through paginated `conversations.list`; 429 honours `Retry-After`; a bot token is rejected for `search_messages`.
- Vault: a Slack token is stored and read per user and connector, with a distinct HKDF label.

Tests to keep in chat: replace the "Slack is not connected" assertion in `test/connector-commands.test.js` with a check that the prompt routes Slack to the gateway.
