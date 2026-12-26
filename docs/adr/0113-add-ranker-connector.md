# 0113. Add the ranker connector

Status: Accepted by the owner (2026-12-26)

## Context

Chat and search answer "kiro amazon install" wrongly. search.flisk.si has no product knowledge: it matches the words in pages, so it returns pages that mention Amazon and install steps instead of the Kiro product and its official homepage.

Ranker (ranker.flisk.si) is a public, keyless Cloudflare Worker that ranks GitHub products by stars gained. Its database holds one row per product: slug, repo, name, tagline, homepage, license, language, topics, verified, and star snapshots. That is enough to resolve a product name to an entity and to give its official homepage, which search needs.

Ranker's read surface today:

- `GET /api/trending?period=daily|weekly|monthly|yearly` returns a JSON array of `{rank, slug, name, repo, stars, gain, verified, period}`.
- `GET /api/repos` returns a JSON array of `{slug, repo}` for every listed product.
- `GET /api/search?q=&period=daily` returns `{n, total, html}`. The `html` field is a rendered fragment, not data. It matches about 880 products by name, tagline and topics.

There is no JSON lookup by name. Search cannot yet take the homepage from Ranker without parsing HTML, which the connector must not do.

## Decision

One keyless connector, `ranker`, with `kind: "none"`, `auth: "none"` and three read actions, all `GET`:

- `trending`: `GET /api/trending`
- `list_products`: `GET /api/repos`
- `search_products`: `GET /api/search`

No vault entry and no user grant. The file is `connectors/ranker.json` and follows `connectors/maps.json`. `validate.mjs` checks that `service` matches the file name and that every read uses `GET`.

The connector does not add a lookup action. The name-to-product lookup is a gap in Ranker, named in Consequences, and it is built in `flisk-sh/ranker`, not invented in the connector.

## Consequences

Open gap: Ranker needs a JSON `GET /api/lookup?q=` that returns `slug`, `name`, `tagline`, `homepage`, `topics` and `stars`. It is built in `flisk-sh/ranker`. Until it exists, search cannot resolve "kiro" to its homepage, and the "kiro amazon install" case stays wrong.

Once lookup exists, search must call it in parallel with the current search, with a timeout (suggested 1.5 s). If lookup returns a product, search shows its homepage first. If lookup times out or returns nothing, search falls back to today's result, so a slow or down Ranker never blocks search.

Risks:

- Search results from `search_products` are HTML. Any consumer that reads `html` as data is wrong. The catalog says so, and the connector returns it unchanged.
- Ranker has no auth, so the gateway must rate-limit `ranker` calls per IP and per app.
- The catalog lists only paths the Worker serves today. If Ranker changes a path or a query name, all three actions break together.
- `period` values must match Ranker's four periods. A new period needs a catalog change.

Not in this ADR: mentions (`/api/mentions`), badges (`/badge/<slug>.svg`) and any write. They are left out until a caller needs them.
