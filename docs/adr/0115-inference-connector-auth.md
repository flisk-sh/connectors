# 0115. Inference auth: chat holds one shared key, no inference connector

Status: Accepted by the owner (2026-12-26): no inference connector. [0135](0135-inference-keeps-its-key.md) extends the exception to every service that calls inference

## Context

A design note proposed an `inference` connector in `flisk-sh/connectors`, backed by `flisk-sh/flisk-inference` (`inference.flisk.si`). The note asked how the upstream key should be held and how quota should be attributed.

What the sources show today:

- `inference.flisk.si` is a Cloudflare Worker (`services/app/web/src/worker.ts` in `flisk-sh/flisk-inference`). It is an OpenAI-compatible `/v1/chat/completions` endpoint. Keys are created by GitHub-signed users and stored hashed in D1. It has no connectors token (fa1) verification. Its README says so in terms of its own keys only.
- Limits in `wrangler.toml`: `DAILY_LIMIT=100` (model requests per day, shared by all keys), `DAILY_NEURONS=5500`. The portal's `perMinute` is 30 per key. The README says that limit is counted in each Worker instance's memory, so it is best effort and the real ceiling can be higher.
- Optional overflow: if the Worker has the secret `OPENAI_API_KEY`, requests beyond the free allowance go to OpenAI, capped by `OPENAI_DAILY_LIMIT` (default 100). That is a paid path. Whether the production Worker has this secret was not checked in this run.
- Chat already calls the inference Worker directly in `src/model.js` (`oneModel`), using `INFERENCE_KEY` (a Worker secret, documented in chat's `wrangler.toml`), and an `INFERENCE` service binding when present. Chat's connectors gateway (`src/connectors-gateway.js`) is separate and only runs when `CONNECTORS_GATEWAY=1` and `CONNECTORS_APP_SECRET` are set. Model calls do not use it.
- Chat already has per-person daily counters in `src/limits.js` (`overDailyLimit`, `WORKERS_AI_PER_PERSON = 40`, `ANON_PER_PERSON_BACKUP = 10`, one global cap for the fallback). These counters live in the Cache API (`caches.default` through `LIMIT_CACHE`). The read and write are not atomic, the counter is per data centre, and the function returns "not over limit" when no cache is bound. So they are a soft limit, not a hard quota.
- Error text can carry provider text to the page. `explainModelError` passes `meta.raw` through, up to 220 characters. The network catch in `oneModel` returns `e.message` up to 150 characters.
- ADR 0002 says a platform key stays in its owning service's vault and never enters the connectors vault. ADR 0005 says a write or spend action needs the user's approval. Both apply to connector calls. Chat's direct model calls are not connector calls.
- Per the request context, `translate.flisk.si` is down because its Workers AI call fails, and it shares the account's free neuron allowance. This was not verified in this run.

Three analyses were reconciled:

- Shared key held by the calling app (chat's Worker secret), no connector.
- Connector `kind: "platform"` with a caller secret, plus an `x-on-behalf-of` login. This needs inference to accept a new caller scheme, which does not exist in its source, and it adds a gateway hop for every model call.
- Shared key held by chat, with admission control in front of it, and a later phase where inference verifies fa1 tokens.

## Decision

Chat keeps calling `inference.flisk.si` directly. No `inference` connector is added by this ADR. The auth choice is the **shared platform key held only by the calling app**: chat keeps one inference key, `INFERENCE_KEY`, stored as a Worker secret in chat. It is never placed in `connectors` `platformEnv`, never placed in the connectors vault, and never offered as a connection.

This is an exception to the spirit of ADR 0002, not an application of it. ADR 0002 says a platform key stays in its owning service's vault. Here chat holds a copy of a Flisk key as a Worker secret. The connectors vault never holds it, so the connector rules are not broken, but ADR 0002 does not expressly allow a second holder outside the connectors vault. Accepting this ADR means the owner accepts that exception (see Open gaps).

Rejected alternatives:

- **Shared key in `platformEnv` of a `kind: "platform"` connector.** It copies a Flisk-owned key into the connectors service, adds a gateway hop for each model call, and makes connectors a single point of failure for model traffic. Limits are global to the key, so it gains no quota.
- **Caller secret plus `x-on-behalf-of` login (`kind: "platform"`).** Inference does not accept that scheme today. It would need a new caller secret in inference and a new trust path across two repos. It is a candidate for phase 2, in its own ADR.
- **Per-user inference keys.** Users sign in with GitHub and can hold at most 10 keys each. Guests have no login. The daily cap, the neuron budget and the per-minute bucket are all global to the portal, so per-user keys give no quota gain.
- **Keyless, forwarding the connectors fa1 token.** Inference does not verify fa1 (ADR 0006), and fa1 is a connectors credential. Guests cannot mint one, so a shared key must exist for guest chat anyway.
- **Model completions as a gateway `call` action.** Marked `spend`, each completion needs human approval (ADR 0005), which breaks chat. Marked `none` or `platform`, it gives guests the shared quota, or adds a hop for no gain.

### Key handling

- The key exists only in chat's Worker secret store. It is sent only in the `Authorization` header from chat's server to `inference.flisk.si`.
- It is never written to a catalog file, a log line, a trace event, a URL, or a response body.
- Before this ADR ships, every error path that can reach the page passes through a redaction step that removes the key value and any `Bearer` token. This covers `explainModelError` (`meta.raw`) and the network catch in `oneModel`.
- A test forces a 401 from upstream and a thrown fetch error, and asserts that neither the key nor the header appears in the page output or in trace events.
- Rotation: `wrangler secret put INFERENCE_KEY` in chat, then revoke the old key in the inference portal. Chat and inference rotate separately.

### Quota and abuse

- Chat is the only attribution point for end users. Each model call goes through one function in `src/model.js`, and every such call must check a per-login counter (signed-in) or a per-visitor counter (guest, keyed on the network-address identity that `src/limits.js` already uses).
- The current Cache API counters are not enough to stop abuse. Before the connector path or any new traffic is enabled, the per-login and per-visitor counters move to a store with atomic increments (D1 or a Durable Object, to be chosen in the implementation ADR). Chat must fail closed when that store is unavailable.
- The shared allowance stays capped at the inference side. Chat keeps its Workers AI fallback cap (`WORKERS_AI_PER_DAY`), which does not cover wolf (see ADR 0116), and budgets neurons per call. Wolf has no daily share of its own yet.
- One inference portal key named `chat` is created, so its usage appears in the portal's per-key tallies. Other apps (build, code, and so on) each get their own key.
- The overflow path (`OPENAI_API_KEY`) is spend under ADR 0005. Either it is confirmed unset on the production inference Worker, or a separate decision enables it for chat. This ADR does not enable it.

## Consequences

Open gaps, not decided here:

- Confirm whether the production inference Worker has `OPENAI_API_KEY` set. If it does, chat's direct calls can spend money outside ADR 0005.
- Confirm the value of `WORKERS_AI_PER_DAY` and whether anything bounds wolf's neurons, against the 5,500-neuron budget and the account's shared 10,000-neuron allowance, which `translate.flisk.si` also uses.
- Whether ADR 0002 permits chat to hold a Flisk platform key as a Worker secret. This ADR assumes yes; the owner must accept or reject that before the auth choice stands.
- Confirm how a guest is identified in chat today. `src/limits.js` says anonymous visitors are counted by network address, which is weak behind shared NATs.
- Choose the store for the per-login counter (D1 or a Durable Object).

Risks:

- The neuron budget is the binding limit. At about 140 neurons per chat call (from the analyses, not verified here), 5,500 neurons is roughly 39 calls a day, shared with other Workers. A single signed-in user can exhaust it for everyone. Per-login limits must exist before traffic grows.
- The 30 requests per minute per key is best effort in inference. Chat must not rely on it. Inference returns 429, and `explainModelError` maps 429 to kind `limit`, which tells the user they are out of credit. That message is misleading and should be shown as a rate limit.
- A leaked `INFERENCE_KEY` lets anyone spend the shared daily allowance until rotation. Rotation is manual, and there is no key version analogue to ADR 0007.
- Provider text can echo request details. The redaction step must cover traces and logs as well as responses.
- Guests are counted by network address. This is bypassed by rotating addresses. Guests are a best-effort tier unless a bot check is added, which needs its own decision.
- Phase 2 (fa1 or a caller secret verified by inference, giving per-login quota at the source) would give inference a secret shared with chat. That needs its own ADR and must not reuse `APP_SECRETS` from connectors.
- If an `inference` connector is later wanted for other apps, this ADR must be revisited. It is chat-only, so the next app does not copy the shared key.
