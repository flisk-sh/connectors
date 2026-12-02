# 0106. Move thor-commerce from chat to connectors

Status: Accepted

## Context

Chat holds the whole Thor storefront integration (paths relative to the chat checkout).

- Two Thor paths. `src/shop-source.js:263-301` `thorSource` posts GraphQL to `${conn.base}/storefront/graphql` with `Authorization: Bearer <grant>`; base is `https://login.flisk.si/commerce` (`capabilities/commerce.json:3`). `src/shop-source.js:348-388` `publicThorSource` posts anonymously to `https://api.thorcommerce.io/<slug>/storefront/graphql` (`:333`), with store ids the shop owner set (`thorPreflight`, `:327-344`). No token is sent (`:322`, `:351`).
- Documents. `src/thor-documents.js:7-12` are copied from `flisk-sh/flisk-thor-storefront` at commit a3cb11b (`:3-4`).
- Thor logic in chat. `moneyText` (`shop-source.js:42-52`), `cartOf` (`:144-162`), the variable rules (`:166-191`) and `sourceOver` (`:195-258`) are adapter code, not presentation.
- Grant storage. `src/connector-grants.js:6` `CONNECTORS = new Set(['thor'])`, so `commerce` cannot be saved at all. Rows sit in D1 table `connector_grants` (`schema.sql:149-155`), sealed with `KEY_SECRET` (`:4`, `:11`).
- Connect flow. `src/connect-thor.js` starts with `connect=thor` and return URL `/connect/thor/done` on the chat origin (`:19-20`), stores the grant (`:37`), mints a chat session (`:39`), and calls the admin tool `list_projects` via `login.flisk.si/thor/read` (`:49`, `:52`). That is the admin connector `connectors/thor.json`, not the storefront grant. Nothing in chat connects `commerce-storefront`; `src/connectors.js:444` says login cannot hand a grant out yet.
- Phrase parser. `src/plugin-commerce.js:18-32` matches `show shop products`, `list shop collections`, `open product <handle>`. Wired by `web/src/connector-commands.js:6,17` and `web/src/App.jsx:607-616`.
- Gateway wiring. `src/index.js:405` (`commerceConn` param), `:537` (`handleShop`), `:561-569` (`/connect/thor/*`), `:639` (sign-out forgets grants), `:850` (`/api/connector` gets `commerce`). `src/shop-route.js:69-79` picks thorSource, publicThorSource or preview. `src/connectors.js:443-449` and `:485` run a second, commerce-only reader.
- Catalog. `plugins/catalog.json:488-497`, status `soon`.

Why it blocks reuse: Build and Code cannot call Thor without copying `shop-source.js`, the connect route and the parser. Only chat holds the grant code.

## Decision

Two connectors, one adapter.

- `commerce`, kind `oauth`. File `connectors/commerce.json` (already in this checkout). The visitor approves one store on login's consent page; login returns an opaque `t1.` grant. The gateway keeps it in the vault (D1, HKDF per user+connector) and sends it to `login.flisk.si/commerce/*` server to server. Actions:
  - `products_list` read, `POST /storefront/graphql`, operation ProductGrid.
  - `product_get` read, ProductDetail. `product_price` read, ProductPrice.
  - `cart_create` write, CartCreate. `cart_add_line` write, CartAddLine, quantity 1 to 10000.
  - Dropped: `categories_list` (`GET /categories` is an unverified guess; chat takes categories from ProductGrid, `shop-source.js:197-203`) and `checkout_url` (chat reads `checkoutUrl` from the cart object). No pay or order action.
- `thor-storefront`, kind `none`. New file. Anonymous read of a public storefront: `products_list`, `product_get`, `product_price`, plus `collections` derived from ProductGrid categories (`shop-source.js:225-229`). Store ids come in the args from the shop spec. No vault row.
- Adapter: `worker/src/adapters/thor-commerce.js`, serves both. Ported from `shop-source.js` and `thor-documents.js` (verbatim). It returns `priceText` next to Thor's raw money object. It never computes a price; the digit rule of `moneyText` stays.
- Secrets. The storefront grant lives only in the vault, opaque; login alone opens it. The public path has no secret: `THOR_TOKEN_HEADER` is never set and stays unset. No platform key.
- Chat keeps only presentation: shop pages (`src/shop.js`, drawing in `shop-route.js`), the owner form (`web/src/ShopStore.jsx`, `shop-store.js`), the "Connect" button (`web/src/App.jsx:140` now links to the gateway's connect URL), and cards for answers. Chat calls `POST /api/call` with an app token and never sees a grant.
- Phrase parser: removed. The model calls the gateway's describe/call instead. Reason: the parser is the only consumer of its own intent table in chat, it covers three phrases, and Build and Code would need copies. The phrases move to `voice` in `connectors/commerce.json` and become eval cases in the connectors repo. Cost: one model call where there was none.
- Write approval. The gateway rule requires an approved pending action for `write`. A buyer's cart on a public shop has none. Decision: the owner's publish of a shop with a store attached is the approval, recorded by connectors for that shop's store, scoped to `cart_create` and `cart_add_line`. This ADR depends on that gateway rule; if it is refused, cart add stays off.

## Migration steps

1. Connectors repo: add `worker/src/adapters/thor-commerce.js`, `connectors/thor-storefront.json`, and the parity test for `thor-documents`. Nothing calls them yet. No user impact.
2. Connectors repo: generic connect route for `commerce`, with a state cookie on the connectors origin. Login must allow the return URL `https://connectors.flisk.si/connect/...` and mint login tokens for that audience. Flag: chat-audience login tokens stop working for this flow; only connects in flight (600 s state, `connect-thor.js:9`) break.
3. Chat: add `POST /api/call` for shop reads and sign-out forgetting (`index.js:639` calls the gateway's per-user forget). Flag `CONNECTORS_GATEWAY`; off keeps today's path.
4. Chat: shop reads from public stores through `thor-storefront` (`shop-route.js:79`, `connectors.js:485`). No user tokens involved, so no user can break. Flag per source.
5. Chat: cart writes and the storefront grant go through the gateway. No user breaks: `saveConnectorGrant` rejects `commerce` today, so no storefront grant rows exist. Flag: `CONNECTORS_GATEWAY`.
6. Remove the phrase parser after the eval cases pass. Flag: those three phrases now reach the model.
7. Delete chat code (list below) only after steps 3 to 6 run one week with no gateway errors.
- Existing `connector_grants` rows with `connector='thor'` belong to the admin connector and move in its own ADR. Default is to reconnect; a one-off copy script opens each row with chat's `KEY_SECRET` and reseals into the vault, then `KEY_SECRET` leaves the migration environment.

## Consequences

Risks
- Grant refresh: login returns a renewed grant (`connect-thor.js:58`). The vault must replace the stored grant in place, or access is lost after expiry.
- Latency: every shop page gains a gateway hop. Keep the 12 s timeout (`shop-source.js:17`).
- Cart approval (see Decision): without it every buyer's `cart_add_line` is refused.
- Two Thor entries in the catalog (`commerce` and admin `thor`) share a provider. Names must stay distinct in descriptions.
- `thor-discover.js` was named in the task but is not in the chat checkout.
- `src/capabilities.generated.js:240` duplicates `capabilities/commerce.json`; it is regenerated, so it goes with the source.

Deleted from chat at the end
- `src/plugin-commerce.js`, `src/connect-thor.js`, `src/connector-grants.js`, `src/shop-source.js`, `src/thor-documents.js`, `capabilities/commerce.json`, `src/capabilities.generated.js` (regenerated without commerce).
- `src/index.js`: `:44-45`, the `commerceConn` param (`:405`), the `/connect/thor/*` routes (`:561-569`), and the commerce part of `:639` and `:850`.
- `src/shop-route.js`: `commerceConn` and source choice (`:65-79`); the rendering stays.
- `src/connectors.js`: `runCommerce` (`:443-449`), its dispatch (`:485`), and the import (`:14`).
- `web/src/connector-commands.js`: the `commerce` parser entry (`:6`, `:17`). The file stays for other connectors.
- `plugins/catalog.json:488-497` after the shop UI reads voice phrases from connectors.
- Tests: `test/plugin-commerce.test.js`, `test/connect-thor.test.js`, `test/shop-source.test.js`, `test/shop-thor-parity.test.js` (moves), `test/shop-public.test.js` (Thor parts), `test/connectors.test.js:326-345`. Review `test/commerce-connector.test.js` before deleting; its contents were not read.

Tests to add (connectors repo)
- Adapter: `moneyText` never invents digits; `thorCheckoutUrl` host rules; `thorPreflight` error codes; a disallowed operation is refused; id and cursor limits; the grant never appears in an answer or error (redact).
- Gateway: `cart_add_line` refused without the shop approval; `thor-storefront` needs no vault row; a renewed grant replaces the stored one.
- Parity: `thor-documents` match the pinned reference commit.
- Chat: a grep test that chat contains no `api.thorcommerce.io`, `/storefront/graphql` or `connector_grants`; shop render tests use gateway fixtures.

## Progress (connectors)

Done on `claude/connectors-commerce-connect-0106`:

- Connect for commerce. `POST /connect/commerce/start` (form t manage, return) sends the visitor to login's `/start?connect=commerce-storefront` with a `done` return on connectors.flisk.si and a sealed state cookie (SameSite=None, 600 s). `POST /connect/commerce/done?s=<state>` takes login's form field `flisk_commerce_storefront_grant` (must start with `t1.`), checks the state, and stores the grant in the vault under the starter's login (kind user-key: the stored `access` is the grant). Code: `worker/src/login-connect.js`, routed from `worker/src/index.js`; the OAuth connect in `worker/src/oauth.js` is unchanged except that its start checks moved into `connectStartForm`. Tests: `worker/test/login-connect.test.js`.
- Writes. `cart_create` and `cart_add_line` are access `write`, so the gateway parks them as pending. The 202 answer now carries `pending.summary`, built from the capability's `summary` template with the args (`worker/src/gateway.js`, `summaryOf`). `validate.mjs` now refuses a commerce publish or update that is not access `write`, and a commerce write with no summary template.
- No product publish or update capability exists in this connector. Thor products are read only here, and the shop's publish in chat writes a shop row, not a Thor product. So the rule is in place for when one is added; it is not a new capability.

Open, outside this repo:

- Login must allow the return URL `https://connectors.flisk.si/connect/commerce/done` and post the grant in the field above. The field name is our assumption and must be agreed with login. Login's token check: `done` requires field `flisk_token`, an fa1 token signed with `APP_SECRETS.login` (app `login`, not anon) whose login is the starter's login (the one sealed in the state cookie). Otherwise the grant is refused and nothing is stored. Until login posts that token and `APP_SECRETS` has a `login` secret, the connect fails closed. The grant stays opaque (only login can open it).
- Renewed grants: login's commerce proxy does not return a renewed grant today. If it starts to, the vault must replace the stored grant in place (no code path does this yet).
- Shop-owner publish approval is not wired. The approval that lets a buyer's cart write run has no capability to hang on; decide the shape (a `publish` pending action per shop store) in a follow-up ADR.
- Register the connect return and the grant field with login before `CONNECTORS_GATEWAY` turns on for commerce.

## What chat deletes afterwards

Only after migration steps 3 to 7 have run for a week with no gateway errors:

- `src/connector-grants.js` (the `connector_grants` store; `commerce` is refused there today, so no storefront rows exist). Drop the D1 table `connector_grants` in a later migration. Keep the `thor` rows until the admin-connector ADR moves them.
- The `publicThorSource` and `thorSource` fallbacks in `src/shop-source.js` (and `src/shop-route.js` source choice) once the gateway path serves every shop read. The rendering and the `moneyText` tests move with them.
- Everything in the "Deleted from chat at the end" list above still applies.

## Decision: product publish shape

Shop owners publish and update products on their Thor store from connectors. The shape is decided here; the Thor write API is not.

- Capabilities. `product_publish` (new product) and `product_update` (existing product) in `connectors/commerce.json`, both access `write`. Inputs are concrete: `handle`, `title`, `description`, `status` (draft or active), and `id` for an update. Each has a summary template (`Publish product {title} to the shop's Thor store`, `Update product {id} on the shop's Thor store`) so the approval line reads as one sentence.
- Writes go through the pending path. A `write` never runs on the call. The gateway stores a pending row with the summary and runs the adapter only after an approve (ADR 0005). Nothing in this decision bypasses that.
- The pending action is the shop owner's publish approval, scoped per shop store. The owner approves the publish or update of a product on that shop's store; an approval for one store does not cover another store. This is the approval that ADR 0106 (Decision, write approval) left open for cart writes.
- The Thor write API is unconfirmed. Thor has not confirmed the operation names or the mutation shapes, so `worker/src/adapters/commerce.js` answers both actions with HTTP 501 and body `{"error":"thor_write_api_unconfirmed"}`. The adapter never calls Thor for them. The operation names `ProductPublish` and `ProductUpdate` in the catalog are placeholders.
- Follow-up when Thor confirms: replace the two stubs with real operations, keep the summary templates and the pending path, and add the eval cases. Until then an approved publish or update fails: `worker/src/gateway.js` maps an adapter error that is not 400 or 401 to a 502 `upstream` answer carrying the message `thor_write_api_unconfirmed`, and the pending row is marked failed. The 501 itself is seen at the adapter, not by the caller. Making the gateway pass the adapter's status through is a gateway change, outside this step.
