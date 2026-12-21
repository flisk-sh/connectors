# Plan

## Rules
1. A connector starts as a JSON file, not a server.
2. Provider keys stay in fleet's and host's vaults.
3. `write` needs the user's yes. `spend` needs the user's yes, or founder approval and budget caps for a founder business.
4. Nothing served from pages.flisk.si gets a session or a token: visitors publish their own pages there.
5. Sign-in, including Google later, belongs in login.flisk.si. So does every connect flow: a site never holds an OAuth app or client secret.

## Stages
- [x] Format and fleet file
- [x] host file
- [ ] chat reads connector files from one source
- [ ] founder runs approved tasks on fleet
- [x] GitHub and Google Maps description files
- [x] Connect GitHub accounts, read only: `login.flisk.si/start?connect=github-read` gives a site an 8-hour grant; `login.flisk.si/github/<path>` makes the read
- [x] Thor commerce description file (`commerce.json`)
- [ ] Connect Thor stores in login (`connect=commerce-storefront`) and a `/commerce/` allow-list proxy that changes together with `commerce.json`
- [ ] Move Linear's OAuth app and token table from chat into login (`connect=linear`)
- [ ] Google Maps (decide who pays for the key)
- [ ] ads, once it has code

## Decided
- Agents outside Flisk may use these connectors, through OAuth on `connectors.flisk.si` ([ADR 0126](adr/0126-who-signs-in-where.md)). Not built yet.

## Open questions
- Commerce: Thor's docs (concepts/api/authentication) say a *public* Storefront project allows anonymous requests and only a *protected* one needs `X-Thor-Storefront-Token`. So a public store needs no secret at all, only ids. For a protected store the token is secret: where does it live, and how does the merchant hand it over (login-hosted form, or Thor OAuth)?
- Commerce: how does a visitor get a store? Thor ships `npx create-thor-store` (guided browser onboarding that ends with project slug, token, price channel, market, currency). Could a fleet computer run it so the credentials land there and never in chat? Unconfirmed; the user does the browser steps.
- Commerce: no cart read or line remove/update was found in the thor-bff operations we looked at (not confirmed absent), so a cart page can only show the create and add-line answers.
- Commerce: is `checkoutUrl` returned by CartCreate and CartAddLine? If so `checkout_url` (`GET /cart/{id}/checkout-url`) and `categories_list` (`GET /categories`) are unneeded or are login proxy routes, not Thor routes. Both paths are unverified guesses.
- Commerce: Thor has real collections (flat, ordered, curated; docs concepts/catalog/collections) but they were only seen on the Admin side, which needs `X-Api-Key` and has no vault home. Whether the Storefront API lists them is unchecked (Thor says not to infer Storefront capabilities from Admin types). Categories stand in until checked.
- Commerce: Thor's store context is `storeId` (not the project slug), price channel, `priceCurrency`/`priceCountry` for the catalog and `currency`/`countryCode` for carts, optional locale, optional B2B company location. It must stay identical from product pages to cart. The server keeps the market-to-ids mapping; the browser only picks a market.
- Commerce: the operations are not yet checked against Thor's public schema.
- Commerce vs thor as the connector name (a rename touches connectors and chat together).
- Who pays for Google Maps?
- Whose provider account runs founder's fleet tasks?
