# 0108. Move web-search from chat to connectors

Status: Accepted

Changed on 2026-12-27: `search` asks search.flisk.si and nothing else. The local backend (`WEB_SEARCH_BACKEND`, step 4) is removed: Flisk sites get outside results from Search, where the rules for them are (flisk-sh/search ADRs [0009](https://github.com/flisk-sh/search/blob/main/docs/adr/0009-flisk-sites-get-outside-results-from-search.md) and [0010](https://github.com/flisk-sh/search/blob/main/docs/adr/0010-what-search-leaves-out.md)). When Search does not answer, `search` is a 502, as before with the default backend.

## Context

Web search is three things in chat today, all reachable without a model or a key:

1. **Connector command** "search the web for ...". `src/plugin-search.js:17-30` parses it. `web/src/connector-commands.js:12,17` maps it to id `search`. `web/src/App.jsx:610-616` runs it and POSTs to `/api/connector` (`src/index.js:846-850`, quota `overQuota(env,'connector')` at 847). `src/connectors.js:480` dispatches to `runSearch` (`src/connectors.js:86-106`), which calls `https://search.flisk.si/mcp` `tools/call search_web` via `mcpCall` (`src/connectors.js:53-60`, env `SEARCH_URL`).
2. **In-chat search engine** `src/search.js`, a fan-out to Wikipedia, Hacker News, GitHub, Stack Overflow, arXiv and DuckDuckGo HTML (`src/search.js:101-141`), bm25 ranking (`:148-173`), a Cache API cache (`:178-205`), `searchWeb` (`:208-252`), `answerFromWeb` (`:256`) and `formatResults` (`:264`). Callers: `src/loop.js:14` (search mode pre-search at `:533`, the model's `{"search"}` action at `:721` and `:832`, no-AI fallback at `:687-692`), `src/index.js:515` and `:1011`, `src/browserpod.js:129`. Mode `search` comes from `web/src/App.jsx:74` through the payload at `:472`.
3. **Fact lookup** `src/lookup.js`: Wikipedia opening paragraphs for plain questions (`lookup`, `:75-94`), the decision to look up (`wantsLookup`, `:42-53`), and `mentions()` for "who cites X" across HN, GitHub, npm and Wikipedia (`:98-122`). Consumers: `src/loop.js:521-522` (lookup), `:541` (`sourcesNote`), `:858` (`withSources`); `src/index.js:798` and `:1011`.

No secrets, D1 tables, KV or OAuth. Upstream calls are unauthenticated (GitHub REST without a token, `src/search.js:113`). The only config is `SEARCH_URL` (default `https://search.flisk.si`). Cache entries live under the synthetic key `https://search.chat.flisk.si/v5` (`src/search.js:192`).

Why it blocks reuse: Build and Code cannot call any of this without importing chat's Worker modules. The search engine, the lookup, the parser and the MCP client are all in the chat bundle, and `connector-commands.js` hard-codes the connector list.

Two engines coexist: the MCP service at search.flisk.si for the command, and the local fan-out for the model. This ADR keeps both behind one connector until one is chosen by measurement (step 4).

## Decision

**Connector:** `web-search`, kind `none` (no user account, no user token, no returned secret). Catalog file `connectors/web-search.json`.

**Catalog actions** (all `access: read`, `returnsSecret: false`):
- `search` `{query}` returns `{results:[{title,url,snippet,source}]}`. Backend selected by `WEB_SEARCH_BACKEND` in the connectors Worker: `mcp` (default first) is `mcpTool: search_web` at `https://search.flisk.si/mcp`; `local` is the adapter fan-out. Both return the same shape.
- `lookup` `{query, lang}` returns `[{title,url,text}]`, http via adapter (Wikipedia `en`/`uk`).
- `mentions` `{name}` returns `[{title,url,text}]`, adapter (HN, GitHub, npm, Wikipedia).

**`worker/src/adapters/web-search.js`** holds: the six source functions and `titled`/`relevant`/`parseDuckDuckGo`/`bm25Rank`/`cacheTopic` from `src/search.js`, `searchWords`/`wikiFor`/`related`/`about`/`mentionName` from `src/lookup.js`, and the 4s and 2.5s timeouts. The Cache API stays (the connectors Worker has one; no binding). The cache key version moves `v5` to `v6` so chat-era entries are not reused.

**Phrase parser:** `parseSearchCommand` moves to `connectors/client/web-search.js` and is shared through the client package every app imports. Reason: the command is matched before any model runs (`App.jsx:610`), must work when every free model is busy, and a model round trip would add latency and cost to a deterministic command. `wantsLookup` (the decision to ground an answer) moves too, because it encodes the connector's own triggers. Chat keeps only the call site in `loop.js:521`, and the call becomes `callConnector('web-search','lookup',{query})`.

**Secrets and tokens:** none for web-search. GitHub's unauthenticated 60/hour limit is the constraint; an optional GitHub token, if ever added, lives as a secret in the connectors Worker, never in chat. `search.flisk.si` is a separate service with no key, so it stays where it is.

**What stays in chat (presentation only):** rendering the result list (`runSearch` formatting, `connectors.js:93-106`, moves to the Web client as markdown), the answer card and the `Sources:` line (`withSources`), and calling the gateway `POST /api/call {connector:"web-search", action, args}` with an `fa1` app token.

## Migration steps

Each step ships alone. Flags are read from env and default to the old path.

1. **Catalog and gateway (connectors repo only).** Add `connectors/web-search.json` with `search` as `mcpTool: search_web`. Chat is untouched. No user impact.
2. **Adapter, shadow-tested (connectors).** Port `src/search.js` and `src/lookup.js` into `adapters/web-search.js` with the same exports. Add `WEB_SEARCH_BACKEND=mcp` default. No user impact.
3. **Chat calls the gateway for the command (flag `CHAT_WEB_SEARCH_GATEWAY`, default off).** `connectors.js` `runSearch` sends the gateway call instead of `mcpCall`. Chat needs a shared HMAC secret (`APP_TOKEN_SECRET`) to mint `fa1` tokens; add it to both Workers first. Live users: none if off; with it on, the `/api/connector` quota (`index.js:847`) moves to the gateway's per-app quota, so counts reset.
4. **Pick the engine by measurement (`WEB_SEARCH_BACKEND=local`).** Run both backends for a week, log `{mcp, local}` results for the same query, and flip only when local matches or beats mcp. Live users see different result lists and sites; cache entries are per host, so no stale answers carry over.
5. **Model grounding through the gateway (flag `CHAT_LOOKUP_GATEWAY`).** `loop.js:521-522`, `index.js:798` and `:1011`, `browserpod.js:129` and `index.js:515` call `web-search.lookup`/`search` through an injected `callConnector`. Latency rises by one hop, and the 2.5s `lookup` timeout must move to the adapter. Live users: slower first token on plain questions.
6. **Client package.** Move `parseSearchCommand`, `wantsLookup`, `mentionName` into `connectors/client/web-search.js`. Chat imports it at `web/src/connector-commands.js:12` and drops the `search` entry at `:17`. The chat connector list is read from `connectors.flisk.si` catalog, not `catalog.plugins`.
7. **Delete from chat** (after steps 3-6 are default-on for 7 days): see Consequences. No OAuth redirect URIs, no D1 tables and no tokens to migrate or re-register.

## Consequences

**Risks**
- Result quality changes between `mcp` and `local`. Mitigated by step 4's shadow run.
- Unauthenticated GitHub and Wikipedia quotas become one shared pool for Chat, Build and Code. Mitigation: the adapter cache and a per-app quota in the gateway.
- DuckDuckGo returns a bot challenge (202) under load. The adapter already treats it as a failure (`search.js:138-139`) and must keep that.
- `mcpCall` is shared with `maps` (`connectors.js:134`). Do not delete it until maps migrates.

**Delete from chat (step 7):** `src/plugin-search.js`, `src/search.js`, `src/lookup.js`, `runSearch` and its `search` dispatch in `src/connectors.js` (`:86-106`, `:480`); from `src/index.js` the imports at `:15-16`, the `lookupFacts` and `search` args at `:515`, `:798`, `:1011`; from `src/loop.js` the imports at `:13-14` and the direct calls; `src/browserpod.js:129` args; from `web/src/connector-commands.js` the import at `:12` and the `search` PARSERS entry at `:17`.

**Tests to add (connectors repo):** `adapters/web-search.test.js` ports the bm25, DuckDuckGo parser, `titled`/`relevant`, `cacheTopic` and `searchWords` cases; `client/web-search.test.js` covers `parseSearchCommand` (polite prefixes, length cap, no match for questions); a gateway test for `search` with both backends and with a 429 from each source. Chat: one contract test that `callConnector('web-search', 'search', ...)` builds the right body and that the markdown result matches the existing snapshot.
