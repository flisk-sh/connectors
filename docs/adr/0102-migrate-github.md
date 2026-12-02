# 0102. Move github from chat to connectors

Status: Accepted

## Context

GitHub code in chat today is two integrations that share one repo:

1. **User connector (OAuth, public_repo).** Sign-in asks GitHub for `public_repo` (`src/github.js:7`, `src/auth.js:8`). `githubLogin` exchanges the code at `github.com/login/oauth/access_token` and reads `api.github.com/user` (`src/auth.js:13-24`). Chat then stores the token on every sign-in (`src/index.js:605-608`) via `saveGithubToken`, which seals it with AES-GCM into D1 table `github_tokens` (`src/github.js:10-22`, `src/keys.js:5-24`, `schema.sql:77-82`). Reads run in `runGithub` (`src/connectors.js:270-286`) against `api.github.com` with the visitor's token, plus `ghGet`, `myPulls`, `findRepo`, `checksLine`, `showItem` (`src/connectors.js:187-268`). Phrase parsing lives in `src/plugin-github.js:34-55`, wired through `web/src/connector-commands.js:8,17`. The web calls `POST /api/connector` (`src/index.js:846-849`, dispatch at `src/connectors.js:483`).
   The token is also pushed into every task computer: `setupGithub` writes it to `/tmp/.flisk-gh-token`, installs a `gh` wrapper and `~/.git-credentials` (`src/github.js:47-68`), called from `src/loop.js:931-935`. `githubNote` and `githubSourceIn` put GitHub instructions into the model prompt (`src/github.js:35-43`, `src/prompt.js:13,92-103,134`).
2. **GitHub App review bot.** `@flisk-chat review` webhook at `/github/webhook` (`src/index.js:471-473`, `src/review.js:200-235`). It signs with `GITHUB_WEBHOOK_SECRET`, mints an installation token from `GITHUB_APP_ID` + `GITHUB_APP_KEY` (`src/github-app.js:8-31`), calls the REST API through `gh()` (`src/github-app.js:33-37`), runs the visitor's model (`src/review.js:112-143`), and posts the review (`src/review.js:149-162`). "review run" starts a Fleet computer (`src/run.js:39-64`) whose result returns to `/github/run-result` (`src/index.js:531`, `src/run.js:66-88`). D1: `auto_repos` (`schema.sql:51-55`), `run_done` (`schema.sql:58-61`), `review_runs` (`schema.sql:121-134`). Alerts go to Discord (`src/review.js:165-171`).

Why it blocks reuse: the token store, the GitHub REST client, the signature check, the review prompt and the phrase grammar are all inside chat. Build and Code cannot call GitHub without copying them, and chat holds a GitHub token it does not need to hold.

## Decision

Connector kinds: **`github` = oauth** (the user's GitHub account) and **`github-app` = platform** (the GitHub App installation, which acts on repos, not as a user).

Catalog `connectors/github.json` (kind `oauth`, capabilities access `read`, no write or spend in this migration):
- `my_pull_requests`: read, http `GET /search/issues?q=is:pr is:open author:{login}` and `review-requested:{login}`.
- `get_pull_request` {repo, number}: read, http `GET /repos/{repo}/pulls/{number}` plus check runs.
- `get_issue` {repo, number}: read, http `GET /repos/{repo}/issues/{number}`.
- `find_item_repo` {number}: read, http `GET /search/issues?q=involves:{login}`.
- `git_credential`: read, `returnsSecret: true`, for the task computer only (see step 5).

Catalog `connectors/github-app.json` (kind `platform`) ships `get_pr_diff` (read, internal), `get_collaborator_permission` (read, internal), `post_pr_review` (write, internal only) and `post_pr_comment` (write, internal only). No run action is in the catalog yet (the Fleet run is not in the connector), and installation tokens are minted inside the adapter, not exposed as an action. Its webhook endpoint is `connectors.flisk.si/webhooks/github-app` (`worker/src/webhooks.js`), checked against the connectors Worker secret `GITHUB_APP_WEBHOOK_SECRET`. Chat's `GITHUB_WEBHOOK_SECRET` is the chat-side name and is not used by connectors.

`worker/src/adapters/github.js` holds the REST paths, the `GITHUB_SCOPE` constant, `canPush`, `ghGet`, the result shaping (structured JSON, not markdown). `worker/src/adapters/github-app.js` holds `verifySignature`, `appJwt`, `installToken`, `gh()`, `runScript`, `startRun`, `runResult`, and the review pipeline `prompt`, `parseReview`, `cleanComments`, `verdictFor`, `priorityLine` (moved with it: they are GitHub-specific output rules).

Secrets: the OAuth token lives in the connectors vault (D1, HKDF per user+connector, per the connectors vault decision). The App private key, App id and webhook secret live as connectors Worker secrets. Chat keeps no GitHub token.
Interim model call: the review model is still the visitor's own AI key in chat's `ai_settings` (`src/keys.js:43`). Until an AI-key connector exists, the platform action calls back `chat.flisk.si/internal/review-model` with a signed body. Flagged, not solved here.

Phrase parsers: they move to `connectors/client/github.js` as a shared client package that every app imports, and are not replaced by model calls. Why: "open pr 12" is deterministic, costs no model call, and `test/plugin-github.test.js` pins its grammar. Build and Code get the same phrases for free. The model still reaches the same actions through the gateway `describe`/`call` tools.

Stays in chat (presentation only): rendering the markdown card from the structured result, `web/src/Settings.jsx` GitHub panel text, `web/src/Plugins.jsx` row, the `github` event in `web/src/events.js:61`, the per-day connector quota (`src/index.js:849`), and calling the gateway with an app token. Chat keeps the runner (`src/loop.js`) that decides when a computer gets credentials, but not how GitHub is called.

## Progress

- Done (connectors PR for the GitHub App): `worker/src/adapters/github-app.js` has the signature check, App JWT, installation token, the review reads (`get_pr_diff`, `get_collaborator_permission`), the two write actions, and the webhook intake `handle_webhook`. The route `POST /webhooks/github-app` (`worker/src/webhooks.js`) is off unless `GITHUB_APP_ENABLED=1`.
- Open: the review model call (interim, needs an AI-key connector), the review prompt and comment shaping (chat's `src/review.js`), the `auto_repos` store for automatic reviews, the Fleet run for `review run`, and posting the review from a webhook. Posting a review from a webhook would skip the pending-approval path, so it waits for the ruling in Consequences. The App is not registered yet.

## Migration steps

1. Connectors repo only: add `connectors/github.json`, `connectors/github-app.json`, both adapters, and their tests. Nothing in chat changes. Ships alone.
2. Add `connectors/client/github.js` with the parser moved verbatim from `src/plugin-github.js`. Chat's `src/plugin-github.js` becomes a re-export. No user impact.
3. Connect flow in connectors: `connectors.flisk.si/connect/github/start` and `/callback`. **FLAG (live users):** existing `github_tokens` rows are NOT copied (chat's AES key differs from the vault's HKDF key). Every signed-in user loses GitHub reads until they reconnect. Chat's `/auth/start?again=1` (`src/connectors.js:212`, `src/index.js:569`) redirects to the new flow; the Settings copy says so.
4. **FLAG (OAuth redirect URI):** GitHub OAuth apps accept one callback. Login's callback is `${PUBLIC_ORIGIN}/auth/callback` (`src/auth.js:6`). Register a second OAuth app for connectors (or move the callback, which breaks sign-in). Owner must create it and set its client id and secret in connectors.
5. Pods: chat's `setupGithub` (`src/github.js:47-68`, called at `src/loop.js:931`) takes the token from gateway action `git_credential` instead of D1. Pods already running keep their old credentials until the task ends. Flag: `returnsSecret` means the token crosses into chat's Worker once per task. Acceptable for now, to revisit with a pod-direct design.
6. Webhook cutover: **FLAG (GitHub App settings):** the App's Webhook URL must change from chat's origin to `connectors.flisk.si/webhooks/github-app`. Copy the value of chat's `GITHUB_WEBHOOK_SECRET` into the connectors Worker as `GITHUB_APP_WEBHOOK_SECRET` first, under that new name. Chat's `/github/webhook` and `/github/run-result` stay as thin proxies for 7 days so in-flight runs and deliveries still land.
7. Sign-out and account deletion: `src/index.js:639` and `:857` call the connectors `DELETE` instead of `forgetGithubToken`. Sign-in stops writing `github_tokens` (`src/index.js:608`).
8. Web: `Settings.jsx`, `Plugins.jsx` and `events.js` read connection status from the gateway (`list_connections`). Presentation-only change.
9. Drop chat tables after 30 days, with a D1 export first: `github_tokens`, `auto_repos`, `run_done`, `review_runs` (the analytics move with the review pipeline).

## Consequences

Risks: a GitHub outage now fails in two services. The `returnsSecret` token path (step 5) is a new exposure. Write actions via webhooks have no pending-approval step under the gateway rules (write and spend need an approved pending action); the signed GitHub delivery is treated as the approval. Owner must confirm that ruling. Redirect-URI and App-setting changes are manual and must be sequenced with step 3.

Chat files deleted at the end: `src/plugin-github.js`, `src/github.js`, `src/github-app.js`, `src/review.js`, `src/run.js`; `src/connectors.js` lines 187-286 and the `github` dispatch at line 483; `src/auth.js` `GITHUB_SCOPE` import (keeps `githubLogin` and `githubAuthorizeUrl` for identity only); `src/loop.js` import and `setupGithub` call; `src/prompt.js` `githubNote` and `githubSourceIn`; `web/src/connector-commands.js` github parser entry; `schema.sql` `github_tokens`, `auto_repos`, `run_done`, `review_runs`; the `github` branch in `src/index.js` (`/github/*` after step 6, `/api/connector-key` github delete).

Tests to move or delete from chat: `test/github.test.js`, `test/plugin-github.test.js`, `test/review.test.js`, the github cases in `test/connectors.test.js`. Keep `test/connector-route.test.js` for the other connectors.
Tests to add in connectors: each catalog action against recorded GitHub fixtures; vault round-trip per user+connector; signature check including a bad header; run-result accepted once per pod; `runScript` golden output; `setupGithub` script golden test; ported parser cases; a check that chat's source tree has no `api.github.com` string outside tests.
