# connectors

One description per service of what it can do, so Flisk products and agents can share it.

**Status: first draft.** These are description files and a checker. Nothing here connects accounts, stores keys,
calls a service or enforces approval.

| Connector | Auth | Actions |
| --- | --- | --- |
| [fleet](connectors/fleet.json) | fleet API key | 6 |
| [host](connectors/host.json) | host API key | 5 |
| [github](connectors/github.json) | login.flisk.si, `connect=github-read` | 9 (read only) |
| [thor](connectors/thor.json) | login.flisk.si, `connect=thor` (Thor OAuth, PKCE, built) | 3 (Admin reads via Thor MCP; no write) |
| [commerce](connectors/commerce.json) | login.flisk.si, `connect=commerce-storefront` (not built in login yet) | 7 (Thor prices and hosted checkout; no pay or order action) |
| [linear](connectors/linear.json) | Linear OAuth (moving to login.flisk.si) | 5 |
| [google-maps](connectors/google-maps.json) | Google API key, billed | 2 |
| [maps](connectors/maps.json) | none (maps.flisk.si, free) | 3 |

Not yet: ads, which has no API to describe. Also not yet: the commerce connect in `login` (see below). See [docs/plan.md](docs/plan.md).

## Where connections live

Two repos, no third place:

- **`flisk-sh/login`** owns every sign-in and every *connect* flow: the GitHub OAuth app, the redirect, and what is kept afterwards. A site never has its own OAuth app or client secret. `login` hands a site a signed identity token, and for a connector a short-lived grant (GitHub today). A site that needs a connector asks `login`, not GitHub.
- **`flisk-sh/connectors`** (this repo) describes what each connector can do, so chat, agents and sites read one source. It holds no keys and connects nothing.

Provider keys that are not a user's own sign-in stay in fleet's and host's vaults.

Commerce (Thor) is described only. `flisk-sh/login` has no `connect=commerce-storefront` and no `/commerce/` allow-list proxy, and `src/grant.js` there is GitHub-specific. Per Thor's docs, a public Storefront project needs no token (anonymous requests are allowed) and a protected one needs `X-Thor-Storefront-Token`, which is secret. So a public store connects with ids only; how a merchant hands over a protected store's token (a login-hosted form, or a Thor OAuth flow if one exists) is undecided. Nobody is asked for a token in chat; until login can supply the grant a shop stays in preview. The Storefront schema exposes only categories, so the connector treats categories as collections (real collections need the Admin key, which has no vault home). No cart read or line update/remove operation was found in the thor-bff operations we looked at, so only create and add line are described. Unverified: the file has not been checked against Thor's public schema, no live store was contacted, and the REST paths `GET /categories` and `GET /cart/{id}/checkout-url` are guesses (it is open whether `checkoutUrl` comes back from CartCreate and CartAddLine instead, and whether these are login proxy routes rather than Thor routes). `commerce.json`, chat's future `capabilities/commerce.json` and login's `/commerce/` allow list must change together.

GitHub (read only) is built: see [flisk-sh/login](https://github.com/flisk-sh/login). Linear still runs inside `flisk-sh/chat` (its own OAuth app and `linear_tokens` table) and is the next one to move into `login`.

## A connector login runs (Thor today)

Anything can be a connector. For one that signs in with OAuth, the description holds everything provider-specific: the `oauth` block (authorize and token addresses, scope, RFC 8707 `resource`, PKCE, the client document and the redirect), the `mcp` server, and which MCP tools are allowed (`capabilities[].mcpTool` of the read actions). `flisk-sh/login` keeps a copy at `connectors/thor.json` and builds the flow and its allow list from it, so adding a provider is a description plus a `connect` name, not new code. There is never a client secret: public PKCE clients only. The merchant approves once on the provider's page; nobody types an id or a token.

## Format

| Field | Meaning |
| --- | --- |
| `service`, `origin` | Name (same as the file name) and https address |
| `auth` | `none`, `login.flisk.si`, `fleet-key`, `host-key`, `github-oauth`, `linear-oauth` or `google-api-key` |
| `connect` | For `login.flisk.si`: the option a site passes to `login.flisk.si/start?connect=...` to get a grant (`github-read`, `commerce-storefront`) |
| `capabilities[].graphql` | `true` on a GraphQL action: it must `POST`. A GraphQL read may `POST` and stays `read`, but its `input.operation` must be a query name (the validator refuses names such as `CartAddLine`). A write needs no flag |
| `capabilities[].id`, `title`, `does` | What the action is |
| `capabilities[].http` | Method and path |
| `capabilities[].access` | `read`, `write` (changes something) or `spend` (may cost money) |
| `oauth` | Optional, for `login.flisk.si` connectors login signs in to: `authorize`, `token`, `scope`, `resource`, `pkce` (`S256`), `client`, `redirect`. Never a secret |
| `mcp`, `capabilities[].mcpTool` | Optional: the service's MCP server and the tool there that does the same action. Required on every read when `oauth` and `mcp` are both set: login runs only those tools |
| `capabilities[].returnsSecret` | `true` when the answer holds a credential. Do not log it or show it to a model |

`access` and `returnsSecret` are labels. Whatever uses a connector has to act on them.

`fleet.json` is also in `flisk-sh/chat` as `capabilities/fleet.json`, and `thor.json` is in `flisk-sh/login` as `connectors/thor.json`. `maps.json` is a copy of `docs/capabilities.json` in `flisk-sh/maps`, which chat syncs as `capabilities/maps.json`. `check-chat-copy.mjs` fails when the two differ; CI runs it on pushes, pull requests and daily. It does not copy changes.

## Check

```bash
node validate.mjs
node --test validate.test.mjs
node check-chat-copy.mjs
```

## License

MIT, see [LICENSE](LICENSE).
