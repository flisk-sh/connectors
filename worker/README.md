# connectors.flisk.si (worker)

One Cloudflare Worker that owns every connector. Apps (chat, build, code, account) call it server to
server and never see a provider token. Adding a connector is one file, `connectors/<name>.json`, at the
repo root. An optional `worker/src/adapters/<name>.js` is only for APIs that do not fit the MCP or
GraphQL shape.

## Routes

| Route | Auth | What it does |
| --- | --- | --- |
| `GET /api/connections` | App token, `read` | Lists every connector with this user's status (`connected`, `needs_reconnect`, `not_connected`, `available`). |
| `POST /api/call` | App token, scope by action | Body `{connector, action, args}`. Read answers 200 now; write or spend answers 202 with a pending id. |
| `POST /api/pending/<id>/approve` | App token, `approve`, same login | Runs a pending call once. Expired (more than 10 minutes) or used: 410. |
| `POST /api/revoke-all` | App token, `manage` | Revokes every grant of this login. |
| `POST /mcp` | App token, `read` | JSON-RPC MCP server with exactly three tools: `list_connections`, `describe`, `call`. |
| `POST /connect/<name>/start` | form `t` (App token, `manage`) and `return` | Top-level navigation. Answers 302 to the provider's authorize page (PKCE S256). |
| `POST /connect/<name>/done` | `s` (state, in the URL) and login's form field `flisk_<connect>_grant` | Login-brokered connectors only (kind `user-key`, auth `login.flisk.si`, e.g. `commerce`). Login posts the grant back; answers 303 to the return URL. |
| `GET /oauth/<name>/callback` | provider redirect | Checks the state, exchanges the code (no client secret), stores the grant, answers 303 to `return?connected=<name>`. |
| `GET /oauth/<name>-client.json` | none | The public OAuth client metadata. Its `client_id` is its own URL. |

Rules that hold on every route:

- Any request with an `Origin` header on `/api/*` or `/mcp` is refused 403. Only server to server calls work.
- Every JSON answer is `cache-control: no-store`.
- Results from a provider go back wrapped as `{"untrusted": true, "source": "<connector>", "data": ...}`.
- Actions with `returnsSecret: true` are never exposed. Read actions whose args mention `mutation` or
  `subscription` are refused 400.
- An action runs through its adapter (`src/adapters/<name>.js`), an OAuth MCP tool (`mcpTool`), or the generic
  GET transport (kind `none`, see Adapters). An action with none of these answers 501 `not wired yet`, so
  platform connectors (`fleet`, `host`, `google-maps`) answer 501 until their adapters land.

## Secrets

Set with `bunx wrangler@4 secret put <NAME>`. Never commit them.

- `VAULT_KEY`: master key for the grant vault (HKDF input). Missing or empty means 503 on every route that
  needs it. There is never an empty-string key.
- `APP_SECRETS`: JSON object `{"chat": "...", "account": "...", "build": "...", "code": "..."}`, one HMAC
  secret per app. It verifies the `fa1` app tokens.

The D1 binding is `DB` (database `flisk-connectors`, migration `migrations/0001_init.sql`).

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

1. Add `connectors/<name>.json` at the repo root. Its `kind` is `oauth`, `user-key`, `platform` or `none`
   (missing means derived: `auth: none` gives `none`, an `oauth` block gives `oauth`, the platform auth names
   give `platform`, anything else gives `user-key`).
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
400), sends one GET with `redirect: 'manual'`, and returns the JSON (or `{"text": ...}` for a non-JSON body). An
upstream status other than 2xx is a 502. No other args are sent. Writes never take this path.

### The weather template

`connectors/weather.json` with `src/adapters/weather.js` is the worked example: `find_place` (geocode) and
`forecast` (Open-Meteo), with its tests in `test/adapters/weather.test.js` and `test/transport.test.js`.

Tests for an adapter stub `fetch` and call `call()` directly, as `test/adapters/weather.test.js` does.

## Widget: My connections (`GET /embed`)

An app can show the user's connections in an iframe. The frame is a small page with inline CSS and JS. It sends
no cookies and reads none, and it never navigates.

- `GET /embed` answers the page with `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline';
  style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors https://chat.flisk.si https://account.flisk.si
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
bun run deploy     # builds, then wrangler deploy (never run from CI)
```

`src/catalog.generated.js` and `src/adapters.generated.js` are build outputs. They are git-ignored; run `bun run build`
before `bun test` on a fresh checkout. `bun test` alone fails until they exist.

- `test/connect.test.js` is the acceptance test: the fixture `test/fixtures/fake.json` goes through connect start,
  the provider callback and `/api/call`, with a stubbed provider. Nothing in `src/` names it.
- `test/gateway.test.js` covers the mutation refusal, write, pending, approve once, the 410 on the second approve,
  expiry, tampered args, the three MCP tools, and refresh on 401 and on expiry.
- `test/embed.test.js` covers the `/embed` headers, the origin allow-list in the page script, and the body-token route.
- `test/index.test.js`, `test/vault.test.js`, `test/app-token.test.js` and `test/catalog.test.js` cover the core.
- `test/transport.test.js` covers the generic GET transport and the weather adapter through the gateway. `test/adapters/weather.test.js` covers the weather adapter alone.

## GitHub App webhook (ADR 0102)

`POST /webhooks/github-app` is off unless the Worker variable `GITHUB_APP_ENABLED` is exactly `1` (404 otherwise).
When on, the delivery's `X-Hub-Signature-256` is checked in constant time against `GITHUB_APP_WEBHOOK_SECRET`
(401 on a bad, missing or malformed signature, and when the secret is unset). The event then goes to the
`github-app` adapter's `handle_webhook` intake, which answers 202 with the decision and posts nothing.

Secrets for it, all set with `bunx wrangler@4 secret put <NAME>`: `GITHUB_APP_ID`, `GITHUB_APP_KEY` (PKCS#8 PEM),
`GITHUB_APP_WEBHOOK_SECRET`. The App itself is registered by its owner; until then leave `GITHUB_APP_ENABLED` unset.
