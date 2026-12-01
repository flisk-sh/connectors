# 0101. Move linear from chat to connectors

Status: Accepted

## Context

Chat runs Linear itself, in three places.

- Phrase parser: `src/plugin-linear.js:19-71` matches English commands ("my issues", "open ENG-12", "close ENG-12", "assign ENG-12 to me", "create a linear issue in ENG for ..."). The web bundle imports it too (`web/src/connector-commands.js:9`, `PARSERS` at line 17), and `web/src/App.jsx:607-617` runs the match in the browser.
- Server calls: `POST /api/connector` (`src/index.js:844-849`) goes to `runConnector` (`src/connectors.js:476-490`, Linear dispatch at line 484) and then `runLinear` (`src/connectors.js:364-438`). Every request is GraphQL to `https://api.linear.app/graphql` (`src/connectors.js:339`). Writes are `issueCreate` (line 397) and `issueUpdate` (line 432).
- Credentials: two shapes in one chat D1 table, `linear_tokens` (`schema.sql:84-91`, read at `src/connectors.js:294-297`).
  - A personal API key pasted in Settings, saved by `POST /api/connector-key` (`src/index.js:853-862`, UI `web/src/Settings.jsx:164-204`).
  - One-click OAuth: `/connect/linear/start` and `/connect/linear/callback` (`src/index.js:614-633`), scope `read,write` (`src/connectors.js:303-311`), token exchange at `https://api.linear.app/oauth/token` (`src/connectors.js:317`). The stored value gets an `oauth:` prefix and is sent as `Bearer` (`src/connectors.js:339`).
- Encryption: `src/keys.js:6-8` derives the AES-GCM key as SHA-256 of `"chat-review-keys:" + KEY_SECRET`. `upsertSealed` is at `src/keys.js:27-33`. This is not the per-user HKDF of the connectors vault, so chat rows cannot be opened by connectors without chat's `KEY_SECRET`.
- Lifecycle: sign-out deletes the row (`src/index.js:639`). The Settings status flag is `src/index.js:718-719`. The Plugins row is `web/src/Plugins.jsx:58-73`. The catalog entry is `plugins/catalog.json:459-466` (`status: ready`, `owner: third-party`).

Why this blocks Build and Code: the OAuth app credentials (`LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`), the redirect URI (chat origin) and the token store all live in chat. The parser is English-only and ships to the browser, so another app cannot reuse either path.

## Decision

- Connector: `linear`, kind `oauth`. The one-click flow already exists and gives revocable read/write scopes. A `user-key` kind was rejected because it would make users paste secrets into every app. Pasted keys stay accepted as a credential shape inside the same vault row (marked like today's `oauth:` prefix) until step 6.
- Catalog, `connectors/linear.json`, transport `http` through the adapter (GraphQL):
  - `list_my_issues`, access `read`: `viewer.assignedIssues`, open states only, first 10 (`src/connectors.js:370`).
  - `get_issue {key}`, access `read` (`src/connectors.js:379`).
  - `create_issue {title, team?}`, access `write`: team lookup (line 391), then `issueCreate` (line 397).
  - `close_issue {key}`, access `write`: moves to a completed state (lines 406-432).
  - `assign_issue {key, to}`, access `write`: `to` of `me` means the viewer, otherwise a user search (line 422). Empty `to` is unassign.
  - `returnsSecret: false`. Every `write` action runs only after the user approves a pending action.
- `worker/src/adapters/linear.js` owns: the GraphQL calls and query shapes above; the key pattern `LINEAR_ID` (`src/connectors.js:290`); the 12 s timeout (`TIMEOUT_MS`, line 12); the header rule (`oauth:` becomes `Bearer`, else raw key, line 339); the error mapping where 401/403 becomes "reconnect" (line 345); and the team rule (one team auto-picked, several means ask, lines 395-396).
- Secrets: the OAuth client id and secret become Worker secrets on connectors. The user token lives in the connectors vault (D1, HKDF per user and connector). No platform key is involved. Nothing Linear-related stays in chat.
- Phrase parsers: replaced by the model calling the gateway (`describe`, then `call`). They are not moved into `connectors/client/linear.js`. Reasons: (1) writes need pending approval either way, and a shared parser that calls `create_issue` directly would bypass the gate Build and Code also need; (2) English phrases would be copied into every app and would not cover the seven locales in `src/i18n*.js`; (3) the model gets the action list from `describe`. Cost: "my issues" now takes a model turn. Accepted.
- What stays in chat: presentation only. It renders the gateway answer as a card or text (`toConnector` in `web/src/App.jsx`), calls `POST /api/call` or `POST /mcp` with an `fa1` app token minted by chat's Worker, and links "Connect Linear" to the connectors connect flow.

## Migration steps

Each step ships alone. Flags are Worker vars in chat unless stated.

1. Connectors repo only: add `connectors/linear.json`, `worker/src/adapters/linear.js`, the generic OAuth connect for `linear`, vault storage and tests. Chat is unchanged. In the Linear OAuth app, add `https://connectors.flisk.si/connect/linear/callback` next to the chat URI (additive).
2. Chat: add `LINEAR_VIA_CONNECTORS` (default off). When on, `runLinear` (`src/connectors.js:364`) is replaced by a gateway call with an `fa1` token. Flag off keeps today's path. Rollback is the flag.
3. Chat Settings: when the flag is on, "Connect Linear" (`web/src/Plugins.jsx:73`) goes to the connectors connect flow. Users who connected in chat keep their chat row but see "Reconnect". Break risk: they must reconnect once, because rows are not re-sealed (see Consequences).
4. Chat: `LINEAR_MODEL_TOOLS` (default off) exposes `describe` and `call` for `linear` to the model. The parser is still present.
5. Chat: remove the parser path. Delete the Linear entries in `web/src/connector-commands.js` (lines 9, 17) and the notice in `web/src/App.jsx:616`, and remove `src/plugin-linear.js` and `test/plugin-linear.test.js`. Remove both flags. Release notes: chat-only tokens are no longer used.
6. Chat: remove the server Linear code: `src/connectors.js` lines 288-362 and 364-438, the `linear` branch at line 484, `src/index.js:614-633`, the `forgetLinearKey` call at `src/index.js:639`, the `linear` branch of `/api/connector-key` at `src/index.js:853-862`, and the paste form at `web/src/Settings.jsx:164-204`. Remove the Linear keys in `src/i18n*.js` (for example `src/i18n.js:763-775`). Move the catalog entry from `plugins/catalog.json` to connectors.
7. Chat: a D1 migration drops `linear_tokens` (`schema.sql:84-91`) at least 30 days after step 6. The drop is irreversible and needs the owner's explicit approval. Then remove the chat-origin redirect URI from the Linear OAuth app.

## Consequences

Risks:
- Users who connected in chat must reconnect once. The chat row uses AES-GCM with a SHA-256 key (`src/keys.js:6-8`), and the connectors vault uses HKDF per user and connector. Re-sealing would need chat's `KEY_SECRET` in connectors, so it is rejected. Steps 3 and 7 carry this.
- "Create issue" now asks for approval first, a behavior change from the direct run.
- "my issues" costs a model turn.
- The adapter needs Linear OAuth token expiry handling. Chat has none today.
- The `overQuota(env, 'connector')` limit (`src/index.js:846`) moves to the gateway's quotas.
- Ordering: step 1 must be deployed before step 2 is switched on.

Deleted from chat at the end (step 6-7):
- `src/plugin-linear.js`, `test/plugin-linear.test.js`
- Linear sections of `src/connectors.js`, `src/index.js`, `src/keys.js` callers for `linear_tokens`
- `web/src/connector-commands.js` (Linear entry), `web/src/Settings.jsx` (Linear group), `web/src/Plugins.jsx` (Linear row), Linear strings in `src/i18n*.js`
- `schema.sql` `linear_tokens` table
- `test/connectors.test.js`, `test/connector-commands.test.js`, `test/linear-oauth.test.js` (Linear cases)

Tests to add in connectors:
- Adapter tests with mocked `fetch` for each of the five actions, including the `me` and unassign cases.
- 401/403 maps to a reconnect error; a timeout returns the error without throwing.
- Vault seal/open round trip with HKDF per user and connector; user A cannot read user B's token.
- `write` actions refuse to run without an approved pending action.
- Catalog JSON lint: `connectors/linear.json` has a valid kind and access values, and no provider code sits outside `adapters/`.

Tests to add in chat: after step 5, no parser import remains; with the flag on, a Linear request reaches the gateway with an `fa1` token; with the flag off, the old path is unchanged.

Out of scope: GitHub, search, maps, weather and commerce in `src/connectors.js` are separate ADRs.
