# 0104. Move notion from chat to connectors

Status: Accepted

## Context

Notion is listed as a connector that is not live. Chat contains only its phrase parser, its catalog row and the "not connected" reply. No code in chat calls the Notion API.

What exists in flisk-sh/chat today:

- `src/plugin-notion.js` (49 lines): `parseNotionCommand(text)` returns `{cmd:'save-to-notion', title}`, `{cmd:'search-notion', query}` or `{cmd:'create-page', title}`, or null. Pure string parsing, no fetch, no token. Inputs over 200 characters return null (the README rule).
- `web/src/connector-commands.js:11` imports it; `:17` maps it as `PARSERS.notion`; `:19-20` derive `CONNECTORS` and `SOON_CONNECTORS` from `plugins/catalog.json`. `:33` `connectorReply` is the "not connected yet" text.
- `plugins/catalog.json:508-517`: `{id:"notion", status:"soon", owner:"third-party", voice:["save to notion"]}`.
- `web/src/App.jsx:607-620` `toConnector`: a non-live connector gets `connectorReply` and nothing is sent. Live ones call `runLiveConnector` (`POST /api/connector`).
- `src/index.js:846-851` routes `/api/connector` to `src/connectors.js`. That file has no Notion branch (its header, lines 1-9, lists only search, maps, weather, github, linear, commerce).
- `src/prompt.js:38` tells the model never to offer Notion and to say it is coming soon.
- Presentation copy: `web/src/Settings.jsx:183`, `src/i18n.js:771`, and `src/i18n-{ar,de,es,fr,nl,uk,zh}.js:664` (`ja` at line 752). Each says "Slack, Google Drive and Notion are still coming soon."
- Tests: `test/plugin-notion.test.js` (44 lines), `test/connector-commands.test.js:7,12,19,64`.
- Docs: `docs/connectors.md:28`.

Auth and storage: none. `schema.sql` has no Notion table, `capabilities/` has no Notion file, and chat stores no Notion token, OAuth state or redirect URI. Live users therefore have no Notion data to migrate.

Why it blocks reuse: Build and Code cannot use the "save to notion" phrase, the catalog row or the not-connected rule unless they copy chat code. The parser is connector knowledge, so it has to live where the connector lives.

## Decision

Connector: `notion`, kind `oauth`. Notion public integrations use OAuth, so the user's token goes in the connectors vault. The OAuth client id and secret are platform secrets in the connectors Worker env, not in chat.

Catalog file `connectors/notion.json` (Notion API base `https://api.notion.com/v1`, the version header is pinned in the adapter; both are external facts not verified in this repo):

| action | access | transport | notes |
| --- | --- | --- | --- |
| `search` | read | http `POST /v1/search` | replaces `search-notion` |
| `create-page` | write | http `POST /v1/pages` | `save-to-notion` and `create-page` both map here; needs an approved pending action |

No other actions for now. `voice` holds the phrases the parser answers: "save to notion", "search notion for", "create a notion page titled".

`worker/src/adapters/notion.js` holds only what the generic path cannot express: the `Notion-Version` header, the parent and `title` property shape for page creation, and mapping Notion's `object_not_found` (page not shared with the integration) to a plain error that chat can show.

Where the token lives: the vault (D1, HKDF per user plus connector). No platform key lives in chat.

Phrase parser: move it to `connectors/client/notion.js`, consumed by every app. Reason: the parser is deterministic, free and has no network effect, so moving it keeps the "no model pretending" behavior for Build and Code too. Replacing it with model-only describe/call would add a model round trip to every "save to notion" and let the model answer for a connector that is not connected. Trade-off: Build and Code will also intercept these phrases; that is a product choice to confirm before step 4.

What stays in chat: presentation only. Chat renders the gateway's text or card and calls `POST /api/call {connector:"notion", action, args}`. The "not connected" text, the Plugins row and the Settings copy are rendered from the connectors catalog status, not from Notion-specific code.

## Migration steps

Each step ships alone. Steps 1-3 are invisible to users.

1. Connectors repo only: add `connectors/notion.json` (status `soon`), move `plugin-notion.js` to `connectors/client/notion.js` and port `test/plugin-notion.test.js`. Chat untouched.
2. Connectors Worker: generic oauth connect flow for notion behind `NOTION_ENABLED=false`. The connect start (`POST /connect/notion/start`) is refused with 503 while the flag is not `'true'`, the same as `/api/call`, so no grant can be made while it is off. Add the new callback URL to the Notion integration as an extra redirect URI (add, do not replace). Live impact: none, since no chat user has a Notion token.
3. Connectors Worker: `adapters/notion.js` with `search` and `create-page`. Flag: none for users. Enable only in staging first.
4. Chat: `web/src/connector-commands.js` imports the notion parser from the connectors client package instead of `src/plugin-notion.js`. Behavior unchanged (still "not connected"). Flag: the client package delivery method must follow the packaging decision in ADRs 0001-0008 (not re-read for this task).
5. Chat: a non-live connector no longer needs a Notion row. `plugins/catalog.json` is read from the connectors catalog. Flag: until step 6 flips notion to `ready`, Notion stays "coming soon" for everyone.
6. Flip `notion` to `ready` in the connectors catalog, enable `NOTION_ENABLED` in production, and change the Settings and prompt copy in all 8 locales. Flag: users who connect get a new OAuth consent screen; no existing tokens are affected. `src/prompt.js:38` must change in the same release, or the model keeps refusing Notion.
7. Delete the chat code listed under Consequences.

## Consequences

Risks:
- Notion's page-sharing rule: a page not shared with the Flisk integration returns `object_not_found`. The adapter has to map it, or chat shows a bare error.
- Rate limits and API version changes are external; pin `Notion-Version` and test a 429 path.
- The phrase parser's greedy title match ("save notes to notion to notion" gives title "notes to notion") is kept as-is by design. Changing it is a separate decision.
- Build and Code will intercept the same phrases once the client package is shared (see Decision).

Deleted from chat at step 7:
- `src/plugin-notion.js`
- `test/plugin-notion.test.js`
- `web/src/connector-commands.js`: the import on line 11, the `notion` entry in `PARSERS` on line 17, the Notion mention in the header comment on line 4
- `plugins/catalog.json`: the notion entry (lines 508-517)
- Notion wording in `web/src/App.jsx:608` (comment), `src/prompt.js:38`, `web/src/Settings.jsx:183`, `docs/connectors.md:28`, and the matching strings in `src/i18n.js:771` and `src/i18n-{ar,de,es,fr,ja,nl,uk,zh}.js`

Tests to add:
- Connectors repo: port every case in `test/plugin-notion.test.js`, including the under-50 ms hostile-input check, to `connectors/client/notion.test.js`.
- Connectors repo: catalog schema test that every `voice` phrase of `notion` parses to an action.
- Connectors repo: adapter tests with a mocked fetch for `search`, `create-page`, `object_not_found` and 429.
- Connectors repo: gateway test that `create-page` (write) is refused without an approved pending action.
- Chat: `test/connector-commands.test.js` cases for notion (lines 19, 64) move to the connectors repo or assert the generic "not connected" path; add a guard that chat source contains no `notion` identifier except copy strings.
