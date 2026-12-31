# connectors.flisk.si (worker)

One Cloudflare Worker that owns every connector. Apps (chat, build, code, account) call it server to
server and never see a provider token. Adding a connector is one file, `connectors/<name>.json`, at the
repo root. An optional `worker/src/adapters/<name>.js` is only for APIs that do not fit the MCP or
GraphQL shape.

## Routes

| Route | Auth | What it does |
| --- | --- | --- |
Every route is listed below. "App token" means `Authorization: App <fa1 token>` with the scope named; "guest" means an
`anon-` login (see App token), which may only read kind `none` connectors.

| Route | Auth | What it does |
| --- | --- | --- |
| `GET /api/connections` | App token, `read`; guest allowed (kind `none` only) | Lists connectors with this user's status (`connected`, `needs_reconnect`, `not_connected`, `available`, `not_wired`, `not_available`). `not_wired` is a platform connector with no adapter: every action answers 501 (see Adapters). `not_available` is a connector whose enable flag is not `'true'` (google-drive: `GDRIVE_ENABLED`), or a platform connector whose `platformEnv` names are not all set to a value (github-app before `GITHUB_APP_ID` and `GITHUB_APP_KEY` are set); its connect start and callback answer 503 `unavailable` too (the same error code the gateway uses for adapter gates). |
| `GET /api/connections` | App token, `read`; guest allowed (kind `none` only) | Lists connectors with this user's status (`connected`, `needs_reconnect`, `not_connected`, `available`, `not_wired`, `not_available`). `not_wired` is a platform connector with no adapter: every action answers 501 (see Adapters). `not_available` is a connector whose enable flag is not `'true'` (google-drive: `GDRIVE_ENABLED`); its connect start and callback answer 503 `unavailable` too (the same error code the gateway uses for adapter gates). |
| `POST /api/call` | App token, scope by the action's `access` (`read`, `write` or `spend`); guest reads of kind `none` only | Body `{connector, action, args}`. Read answers 200 now; write or spend answers 202 with a pending id. |
| `POST /api/pending/<id>/approve` | App token, `approve`, same login | Runs a pending call once. Expired (more than 10 minutes), used or refused: 410. |
| `POST /api/pending/<id>/refuse` | App token, `approve`, same login | Says no to a pending call (ADR 0156): it never runs and cannot be approved afterwards. Answers `{"refused": true}`, also the second time. Expired or already approved: 410. |
| `POST /api/revoke` | App token, `manage` | Revokes one connector's grant. Body `{connector}`; unknown connector: 404. With `only: "app"`, for a sign-out: while an outside agent of the person uses the connection, it is closed to the calling app only (`{revoked: 0, closed: true}`) until the person connects again. |
| `POST /api/revoke-all` | App token, `manage` | Revokes every grant of this login. |
| `POST /mcp` | App token, `read`; guest allowed (kind `none` only) | JSON-RPC MCP server with exactly five tools: `list_connections`, `describe`, `read` (an action that only reads, [ADR 0178](../docs/adr/0178-an-agent-reads-apart-and-reaches-business-and-pages.md)), `call`, `request_status` (what happened to a change an outside agent asked for, ADR 0155). GEL's probe key (`Authorization: Bearer gelp_...`) may run the handshake and `tools/list` here, never `tools/call`. |
| `POST /connect/<name>/start` | form `t` (App token, `manage`) and `return`; `Origin` must be the token's app (`https://<app>.flisk.si`) | Top-level navigation. Answers a page that moves on to the provider's authorize page (PKCE S256), not a 302: a browser holds a form's redirects to the `form-action` of the page with the form. For a login-brokered connector (kind `user-key`, auth `login.flisk.si`, e.g. `commerce`) it answers 302 to login instead. |
| `POST /connect/<name>/done?s=<state>` | No App token. Login's form post; the grant is in the field `flisk_<connect>_grant` (dashes become underscores, must start with `t1.`) | Login-brokered connectors only. Stores the grant for the login that started the connect; answers 303 to the return URL. Any other connector: 404. |
| `GET /oauth/<name>/callback` | provider redirect (`state` checked) | Exchanges the code (no client secret), stores the grant, answers 303 to `return?connected=<name>`. |
| `GET /oauth/<name>-client.json` | none | The public OAuth client metadata. Its `client_id` is its own URL. |
| `GET /embed` | none | The "My connections" widget page (see Widget below). Sends no cookies. |
| `POST /embed/api/connections` | fa1 token in the JSON body `{"t": ...}`, `read` scope; `Origin` must be `https://connectors.flisk.si` | The widget's list call. Same answer as `GET /api/connections`. |
| `POST /webhooks/github-app` | `X-Hub-Signature-256` checked against `GITHUB_APP_WEBHOOK_SECRET` | GitHub App webhook. 404 unless `GITHUB_APP_ENABLED` is `1`; 401 on a bad signature; 202 with the adapter's decision. See the GitHub App webhook section. |

Any other path answers 404. Any other method on a listed route answers 405.

There is no cron. The first request of each hour starts the fleet cleanup; see Fleet cleanup below.

Rules that hold on every route:

- Any request with an `Origin` header on `/api/*` or `/mcp` is refused 403. Only server to server calls work.
- Every JSON answer is `cache-control: no-store`.
- Results from a provider go back wrapped as `{"untrusted": true, "source": "<connector>", "data": ...}`.
- Actions with `returnsSecret: true` are never exposed. A read that can carry a GraphQL document (a capability with `graphql: true` or a pinned `input.operation`, or an MCP
  transport) is refused 400 when its args mention `mutation` or `subscription`. An adapter read that takes plain text (Notion
  search) and a REST GET on the pinned path are not scanned: their args cannot change an operation, so a search for "subscription plan" runs.
- An action runs through its adapter (`src/adapters/<name>.js`), an OAuth MCP tool (`mcpTool`), or the generic
  GET transport (kind `none`, see Adapters). An action with none of these answers 501 `{"error": "not wired yet"}`
  (gateway.js, first match wins). It means the action has no code path yet: nothing is run, and no pending row is
  made for it. A connector with no adapter (for example the platform connectors `host` and `google-maps`) answers 501
  this way for every action. On `/api/pending/<id>/approve` a pending action with no path is marked `failed` and answers 501 too.
- A write or spend action never runs on `/api/call`. It answers 202 with a pending id, and `POST /api/pending/<id>/approve`
  runs it once. A second approve answers 410. `POST /api/pending/<id>/refuse` ends it without running it.

## Secrets

Set with `bunx wrangler@4 secret put <NAME>`. Never commit them.

- `VAULT_KEY`: master key for the grant vault (HKDF input). Missing or empty means 503 on every route that
  needs it. There is never an empty-string key.
- `APP_SECRETS`: JSON object `{"chat": "...", "account": "...", "build": "...", "code": "..."}`, one HMAC
  secret per app. It verifies the `fa1` app tokens. What each app may then do is in `src/app-policy.js` (ADR 0123): a
  scope or connector not listed there is refused (403), whatever the token asks for, except the reads a guest may run. A new app needs a secret and a row.
- `FS1_KEY_<time>`: signs the calls to fleet, analytics and ship (ADR 0129, 0134, 0130). flisk-sh/secrets makes and replaces it, never by hand.
  Without it the `fleet-computers` adapter answers 503 and the hourly cleanup does nothing.
- `GEL_PROBE_KEY`: set by flisk-sh/secrets (`mcpProbeKeys`), never by hand. It lets GEL check `/mcp` (`src/probe-key.js`). Missing: the probe gets
  401 like any other unknown caller.
- `GITHUB_CODE_CLIENT_ID`, `GITHUB_CODE_CLIENT_SECRET`: the GitHub App people sign in with (ADR 0160). flisk-sh/secrets sets them, and `GITHUB_CODE_APP_SLUG` (`workerApps`), never by hand. Missing: `POST /connect/github/start` answers 503.
- `GITHUB_APP_ID`, `GITHUB_APP_KEY`, `GITHUB_APP_WEBHOOK_SECRET`: another app, the review bot. See the GitHub App webhook section.

The D1 binding is `DB` (database `flisk-connectors`, migrations in `migrations/`).

## Env flags and vars

Set in the Worker's environment, not in code. `wrangler.toml` `[vars]` holds only `PUBLIC_ORIGIN` and `GITHUB_ENABLED`.

| Name | Kind | Value | Effect |
| --- | --- | --- | --- |
| `PUBLIC_ORIGIN` | var (in `wrangler.toml`) | `https://connectors.flisk.si` | Declared in `wrangler.toml`. No file in `src/` reads it. |
| `FLEET_CLEANUP_ENABLED` | var (not in `wrangler.toml`) | exactly `1` | Turns on the hourly fleet cleanup. Any other value, or unset, turns it off. ADR 0110, step 2. |
| `FLEET_URL` | var, optional | an `https://` URL | Overrides fleet's base URL for staging. Any other value falls back to `https://fleet.flisk.si`. |
| `GITHUB_APP_ENABLED` | var | exactly `1` | Turns on `POST /webhooks/github-app`. Unset: 404. |
| `GITHUB_ENABLED` | var (in `wrangler.toml`) | exactly `true` | Opens the GitHub sign-in and `list_files`, `read_file` and `save_change` (ADR 0159 to 0161). Any other value: they answer 503. |
| `GITHUB_CODE_APP_SLUG` | secret, set by flisk-sh/secrets | the name in the app's address, `github.com/apps/<slug>` | The link where a person chooses repositories. |
| `SLACK_ENABLED` | var | exactly `true` | Opens the Slack connector (ADR 0105, step 1). Unset or any other value: `POST /connect/slack/start` answers 503 and never redirects to slack.com, the callback refuses before any token exchange, and every Slack action answers 503. |
| `MAPS` | service binding (`wrangler.toml`) | to `flisk-maps` | The maps connector's route to maps.flisk.si. Carries the request when present, in place of the public fetch. |
| `MAPS_URL` | var, optional | an `https://` URL | Overrides the base URL of every maps request (staging). Any other value falls back to `https://maps.flisk.si`. |
| `MAPS_RATE_PER_IP_PER_MIN` | var, optional | a whole number of at least 1 | Maps calls per client IP (`cf-connecting-ip`) per minute. Unset, empty, non-numeric or below 1: 30. Over the limit: 429 with `retry-after`. |
| `MAPS_RATE_PER_APP_PER_MIN` | var, optional | a whole number of at least 1 | Maps calls per app (or per login when no app is named) per minute. Unset, empty, non-numeric or below 1: 120. Checked after the IP limit. Over the limit: 429 with `retry-after`. |
| `THOR_STOREFRONT_RATE_PER_IP_PER_MIN` | var, optional | a whole number of at least 1 | Thor storefront calls (`thor-storefront`, ADR 0106) per client IP (`cf-connecting-ip`) per minute. Unset, empty, non-numeric or below 1: 30. Over the limit: 429 with `retry-after`. |
| `THOR_STOREFRONT_RATE_PER_APP_PER_MIN` | var, optional | a whole number of at least 1 | Thor storefront calls per app (or per login when no app is named) per minute. Unset, empty, non-numeric or below 1: 120. Checked after the IP limit. Over the limit: 429 with `retry-after`. |
| `WEATHER_RATE_PER_IP_PER_MIN` | var, optional | a whole number of at least 1 | Weather calls per client IP (`cf-connecting-ip`) per minute. Unset, empty, non-numeric or below 1: 300. Sized for chat, which sends all its weather calls from one IP. Over the limit: 429 with `retry-after`. |
| `WEATHER_RATE_PER_APP_PER_MIN` | var, optional | a whole number of at least 1 | Weather calls per app (or per login when no app is named) per minute. Unset, empty, non-numeric or below 1: 600. Checked after the IP limit. Over the limit: 429 with `retry-after`. |
| `DB` | D1 binding (`wrangler.toml`) | `flisk-connectors` | Grants, pending rows, `fleet_pods`, `auto_repos`. |

The maps, ranker, weather and thor-storefront limits are per isolate: each Worker isolate counts its own calls, and the Cloudflare rate-limiting rule in front of the Worker is the backstop (`src/rate-limit.js`).

## GitHub ids (ADR 0136)

A login can pass to someone else, so `grants`, `pending`, `fleet_pods` and `auto_repos` keep the numeric GitHub id next to it
(`agent_connections` had it already). A row stored for another id than the caller's is not theirs; when either id is unknown,
the login decides.

- An outside agent and a GitHub App webhook know the id, so their rows get it. An app token does not name one.
- The first request of each hour fills the rows without an id (`src/github-id.js`): at most 5 logins, each asked at
  `GET https://api.github.com/users/<login>`. A login whose account is newer than its oldest row was taken by someone else and
  stays empty, and so does a 404. `github_id_checked` keeps who was asked. A rate limit ends the batch until the next hour.
- A row written without an id clears the login's mark, so it is asked again.

## Fleet cleanup (ADR 0110, step 2)

The first request of each hour starts `cleanFleetPods` (`src/fleet-cleanup.js`) after its answer is sent, only when
`FLEET_CLEANUP_ENABLED` is exactly `1`. It is not a cron trigger, because the free plan allows 5 per account and they are used.
The hour is kept per isolate, so it can run more than once an hour, which is harmless. Without any request it does not run, so a
computer can stay on until the next one. Each run:

- It reads at most 25 due rows of `fleet_pods` (`until` before now, oldest first).
- For each row it calls fleet directly as the row's owner: the token names the row's login and the reason `cleanup`. No gateway, no pending.
- A row is deleted when fleet answers 200, 404 or 410. Any other answer, or a network failure, keeps the row for the next run.
- If both keys or the `DB` binding are missing, the run calls nothing and keeps every row.


## A person's own data

`GET /person-data` gives account.flisk.si a copy of what connectors keeps about one person, and `DELETE /person-data` deletes it
(ADR 0136, `src/person.js`). Only account may ask, with a service token for one person and one use.

- A deletion stops the person's computers first. If one cannot be stopped, nothing is deleted.
- Then it ends agents, and the access at Google, Linear, Slack and Thor. GitHub and Notion ask for a client secret that connectors
  does not have, so the answer tells the person to remove Flisk there.
- Then it deletes the rows, found by GitHub id. Old rows without an id get it first; if GitHub cannot say whose they are, the call fails.
- `src/person-data.js` is a copy from flisk-sh/gel. Do not edit it here.

## Commerce publish stubs (ADR 0106)

`product_publish` and `product_update` (connector `commerce`, access `write`) are real write actions with a summary line
for the shop owner, but Thor's write API is not confirmed. The adapter (`src/adapters/commerce.js`) answers them with
501 `thor_write_api_unconfirmed` and never calls Thor. The operation names `ProductPublish` and `ProductUpdate` are placeholders.

A caller sees this through the gateway:

- `POST /api/call`: 202 with a pending id, like any write.
- `POST /api/pending/<id>/approve`: 501 `{"error": "not_wired", "message": "thor_write_api_unconfirmed"}`. The pending row is marked `failed`.

The adapter answers 501 and the gateway passes that status through as 501 `not_wired`, with the adapter message. An adapter that is gated off answers 503 (for example "Google Drive is not enabled yet") and the gateway passes it through as 503 `unavailable`, so it does not read as an upstream outage. Other adapter errors (not 400, 401, 501 or 503) answer 502 `upstream`. ADR 0106 predates this pass-through.

## App token (fa1)

`token = "fa1." + b64url(payload) + "." + b64url(HMAC-SHA256(secret_for_app, "fa1." + b64url(payload)))`

The payload is `{"app", "login", "exp", "scopes"}`. `exp` is at most 300 seconds ahead. Scopes are
`read`, `write`, `spend`, `approve` and `manage`. The signature check is constant time. A guest login `anon-<8 to 64 hex>` is accepted
with `anon: true` and may only run kind `none` reads (ADR 0006, Guests); other `anon-` logins are refused. Send it as `Authorization: App <token>`, or as the form field `t` on `/connect/<name>/start`.

## Grants

A grant is `{access, refresh, expires}` in D1 table `grants`, sealed as `v1.<iv>.<ciphertext>` with AES-GCM.
The key is HKDF-SHA256 of `VAULT_KEY` with salt `flisk-connectors-v1` and info `grant:<login>:<connector>`.
The additional data is `<login>|<connector>`. An access token is refreshed when it expires within 60 seconds,
or once when upstream answers 401. A refresh is a compare-and-swap on `refresh_version`: the winner refreshes,
and the loser re-reads the stored grant. A refused refresh sets `needs_reconnect`.

## Adding a connector

1. Add `connectors/<name>.json` at the repo root. Its `kind` is required and must be `oauth`, `user-key`,
   `platform` or `none`. The worker can derive a kind at runtime for legacy input, but `validate.mjs`
   requires every catalog file to declare it explicitly.
2. For `oauth`, give an `oauth` block with `authorize`, `token`, `scope`, `pkce: "S256"`, `client` set to
   `https://connectors.flisk.si/oauth/<name>-client.json` and `redirect` set to
   `https://connectors.flisk.si/oauth/<name>/callback`. Add `resource` when the provider needs it, and an
   `mcp` URL.
3. Give each capability `id`, `title`, `does`, `access` (`read`, `write` or `spend`) and `input`. A read
   that goes through GraphQL names `input.operation`. Each one runs through its `mcpTool`.
4. Run `bun run build` (it is also run by `bun run test`). It regenerates `src/catalog.generated.js`.

No code change is needed for an OAuth MCP connector, nor for a kind `none` connector whose read is a plain
GET to an absolute URL (see Adapters).

## Adapters

An adapter is the one file a connector needs when its API does not fit the MCP or GET shape. Add
`src/adapters/<name>.js` for a catalog connector `<name>`. The build (`scripts/build-catalog.mjs`) finds it and
registers it in `src/adapters.generated.js`. Nothing else in `src/` changes.

The contract, one export:

```js
export async function call({ action, capability, args, env, fetch, token, login, connector }) {
  // return any JSON value; the gateway wraps it as {"untrusted": true, "source", "data"}
}
```

- `action` is the catalog capability `id`. `capability` is its catalog entry. `args` is the caller's object,
  already checked against the mutation refusal for reads.
- `token` is the user's access token from the vault for kind `oauth` (refreshed by the gateway before the call)
  or kind `user-key` (the stored key). It is `null` for kinds `platform` and `none`. Never log it or return it.
- `env` holds only the platform env names the connector lists in `"platformEnv": ["NAME"]`, read from the Worker's
  environment. Nothing else from the environment is passed. Values are never returned.
- `fetch` is the gateway's fetch. Always use it, never the global one, so tests can stub it. Send
  `redirect: 'manual'`, as the rest of the Worker does.
- `login` is the user the call is for. Adapters must not use it to pick a different user's data.
- To refuse bad input, throw an Error with `status: 400`. The gateway answers 400 with the message.
  A `status: 401` from upstream with a `token` means the token was refused: the gateway refreshes an oauth token once,
  then answers `needs_reconnect`. Any other throw is a 502 `upstream` with the message (truncated).

Write and spend actions go through pending and approval first, then the same adapter call, exactly like MCP tools.

### The generic GET transport

A capability whose `http` is `GET https://...` (an absolute URL, with `{param}` placeholders) on a `kind: "none"`
connector runs without an adapter. The gateway fills each placeholder from `args` (URL-encoded, a missing one is
400), refuses a URL longer than 8192 characters with a 400 args error before any fetch, sends one GET with
`redirect: 'manual'`, and returns the JSON (or `{"text": ...}` for a non-JSON body). An
upstream status other than 2xx is a 502 (except 400, 404, 422 and 429, which pass through). A pass-through 400 or 422 is the caller's bad input, so its body is `{"error": "args", "message": "upstream HTTP 400"}` (the upstream status and message, labelled args); a pass-through 404 or 429 keeps `"error": "upstream"`. No other args are sent. Writes never take this path.

Time limits (upstream.js, gateway.js): the generic GET gives the upstream 10 seconds for the whole answer, headers and body.
The MCP run (one `initialize`, `notifications/initialized` and `tools/call`, used by OAuth MCP tools and the thor adapter)
shares one 12-second deadline. Past either limit the caller gets `504 {"error": "upstream", "message": "upstream timeout"}`
with `no-store`, and nothing hangs, even when the upstream or the fetch ignores the abort signal. Adapters set their own
limits (for example `AbortSignal.timeout`). The MCP limit is `RUN_TOOL_TIMEOUT_MS` and the GET limit is `HTTP_TIMEOUT_MS`.

A kind `none` connector with no adapter must write its GET as an absolute https URL. A relative path such as `GET /api/x` is refused by `validate.mjs`, because the generic transport would answer 501 "not wired yet".

### The weather template

`connectors/weather.json` with `src/adapters/weather.js` is the worked example: `find_place` (geocode) and
`forecast` (Open-Meteo), with its tests in `test/adapters/weather.test.js` and `test/transport.test.js`.
`forecast` `days` takes 1 to 7 (default 7 when omitted or null). A number outside that range is clamped, not refused: 0 gives 1 day and 99 gives 7. Empty strings, booleans and arrays are refused 400.

Tests for an adapter stub `fetch` and call `call()` directly, as `test/adapters/weather.test.js` does.

## Widget: My connections (`GET /embed`)

An app can show the user's connections in an iframe. The frame is a small page with inline CSS and JS, plus the Flisk Sans stylesheet from flisk.si (its fonts come from raw.githubusercontent.com). It sends
no cookies and reads none, and it never navigates.

- `GET /embed` answers the page with `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline';
  style-src 'unsafe-inline' https://flisk.si; font-src https://raw.githubusercontent.com; connect-src 'self'; frame-ancestors https://chat.flisk.si https://account.flisk.si
  https://build.flisk.si https://code.flisk.si`, `cache-control: no-store` and no `Set-Cookie`.
- The page accepts `postMessage({type: "flisk-connections-token", token})` only from `https://chat.flisk.si`,
  `https://account.flisk.si`, `https://build.flisk.si` and `https://code.flisk.si`. It then calls
  `POST /embed/api/connections` with the fa1 token in the JSON body (`{"t": "<token>"}`). Nothing goes in a URL.
- `POST /embed/api/connections` answers the same JSON as `GET /api/connections`. It is the one browser-callable
  route, so it refuses any `Origin` except `https://connectors.flisk.si` (403), a bad token (401) and a token
  without the `read` scope (403).
- A Connect or Reconnect button posts `{type: "flisk-connect", name}` to the parent, with the parent's origin
  as target. The host app then does the top-level `POST /connect/<name>/start` form itself.

Host snippet (in the app's page, with its own token minted server side):

```html
<iframe id="flisk-connections" src="https://connectors.flisk.si/embed" title="My connections"
        width="320" height="360" style="border:0"></iframe>
<script>
  const frame = document.getElementById('flisk-connections');
  const CONNECTORS = 'https://connectors.flisk.si';
  // The token comes from the app's server, is short lived (at most 300 s), and is never put in a URL.
  frame.addEventListener('load', () => {
    frame.contentWindow.postMessage({ type: 'flisk-connections-token', token: APP_TOKEN_FROM_SERVER }, CONNECTORS);
  });
  window.addEventListener('message', (event) => {
    if (event.origin !== CONNECTORS || event.source !== frame.contentWindow) return;
    if (event.data && event.data.type === 'flisk-connect') {
      // Top-level POST: the host builds a form with t=<token> and return=<https URL on *.flisk.si>.
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = `${CONNECTORS}/connect/${encodeURIComponent(event.data.name)}/start`;
      for (const [k, v] of Object.entries({ t: APP_TOKEN_FROM_SERVER, return: location.href })) {
        const input = document.createElement('input');
        input.type = 'hidden'; input.name = k; input.value = v;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    }
  });
</script>
```

The `postMessage` target is `https://connectors.flisk.si`, so the token only reaches that origin. The frame
accepts the token only from the host's origin, so the host must run on one of the four allow-listed origins.

## Tests

```sh
cd worker
bun install        # only the first time
bun run test       # builds the catalog and the adapter registry, then bun test
```

Another app can try reading and saving code without the live site: `test/github-stand.js` runs the real `github` connector in memory, in
front of a small GitHub that is not real (`test/fake-github.js`). The switch `GITHUB_ENABLED` on the live site is not involved.

## Deploy

A merge to `main` deploys: `.github/workflows/deploy.yml` calls the shared `deploy-worker.yml` in flisk-sh/.github. It runs
the tests, applies new files in `migrations/`, deploys, checks `/embed` and `/mcp` on the live site, and rolls back when the
deploy broke them. Migrations must be additive: a rollback returns the code, never the data. flisk-sh/secrets supplies the
token. Variables set on the live Worker are kept (`keep_vars` in `wrangler.toml`).

## Test files

`src/catalog.generated.js` and `src/adapters.generated.js` are build outputs. They are git-ignored; run `bun run build`
before `bun test` on a fresh checkout. `bun test` alone fails until they exist.

- `test/connect.test.js` is the acceptance test: the fixture `test/fixtures/fake.json` goes through connect start,
  the provider callback and `/api/call`, with a stubbed provider. Nothing in `src/` names it.
- `test/gateway.test.js` covers the mutation refusal, write, pending, approve once, the 410 on the second approve,
  expiry, tampered args, the four MCP tools, and refresh on 401 and on expiry.
- `test/embed.test.js` covers the `/embed` headers, the origin allow-list in the page script, and the body-token route.
- `test/index.test.js`, `test/vault.test.js`, `test/app-token.test.js` and `test/catalog.test.js` cover the core.
- `test/upstream-deadline.test.js` covers the time limits: a silent MCP upstream and a silent GET upstream are 504 in bounded time.
- `test/transport.test.js` covers the generic GET transport and the weather adapter through the gateway. `test/adapters/weather.test.js` covers the weather adapter alone.

## GitHub App webhook (ADR 0102)

`POST /webhooks/github-app` is off unless the Worker variable `GITHUB_APP_ENABLED` is exactly `1` (404 otherwise).
When on, the delivery's `X-Hub-Signature-256` is checked in constant time against `GITHUB_APP_WEBHOOK_SECRET`
(401 on a bad, missing or malformed signature, and when the secret is unset). The event then goes to the
`github-app` adapter's `handle_webhook` intake, which answers 202 with the decision and posts nothing.

Secrets for it, all set with `bunx wrangler@4 secret put <NAME>`: `GITHUB_APP_ID`, `GITHUB_APP_KEY` (PKCS#8 PEM),
`GITHUB_APP_WEBHOOK_SECRET`. The App itself is registered by its owner; until then leave `GITHUB_APP_ENABLED` unset.
