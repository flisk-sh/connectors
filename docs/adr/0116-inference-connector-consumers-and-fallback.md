# 0116. Inference consumers: direct binding, gateway off for models, guests and fallback

Status: Accepted by the owner (2026-12-26) for one part: no inference connector. [0135](0135-inference-keeps-its-key.md) lists the callers. The guest share, counters and redaction rules stay proposed

## Context

Inference (inference.flisk.si) is Flisk's free, shared model service, served by the `flisk-sh/flisk-inference` Worker. It exposes one model, `flisk-wolf`, through an OpenAI-compatible API. The caps in ADR 0114 and ADR 0115 are: 100 model requests a day (`DAILY_LIMIT`) and 5,500 neurons a day (`DAILY_NEURONS`), drawn from the account's shared 10,000-neuron Workers AI allowance. Per-key rate is 30 requests a minute, held in each Worker instance's memory, so it is best effort. The caps are those recorded in ADR 0115 from `wrangler.toml`; the README figures are recorded in ADR 0114. `flisk-sh/flisk-inference` was not cloned or read for this ADR, so its streaming behaviour and output-token cap are unverified. ADR 0114 says the README claims no streaming and 1,024 output tokens, while chat streams and asks for 2,048.

A design note proposed an `inference` connector (kind `platform`) in `flisk-sh/connectors`, with `models` and `chat` actions. ADR 0114 records that proposal as Proposed, and ADR 0115 records the auth choice as Proposed. This ADR decides how each consumer reaches inference: chat, translate, guests, the gateway switch and the fallback chain.

What the sources show:

- Chat calls inference directly from `src/model.js` (`oneModel`), through the `INFERENCE` service binding and the `INFERENCE_KEY` Worker secret. The `INFERENCE` binding exists because a Worker calling a same-domain Worker by its public address fails with Cloudflare error 1033 (chat `wrangler.toml`).
- `src/connectors-gateway.js` is the only use of the connectors gateway in chat. It runs only when `CONNECTORS_GATEWAY=1` and `CONNECTORS_APP_SECRET` are both set. `usesGateway` is false for any `anon-` login, so guests never reach it. Its `call` is used for connector reads, and its `revokeAll` is used at sign-out. Model calls never pass through it.
- The chat fallback chain in `src/model.js` (`modelFrom`) runs in this order: wolf (inference), then up to 6 free OpenRouter models (`OPENROUTER_TRIES`), then Workers AI (`WORKERS_AI_FALLBACK`, Mistral Small 3.1), then Vercel AI Gateway only if its cap is set, then Pollinations (unless `NO_POLLINATIONS=1`). Pollinations is the last step and uses no Cloudflare neurons. Workers AI comes before it and draws on the same neuron allowance as inference.
- Wolf is skipped for a while after a limit answer. `wolfRestUntil` rests until 00:00 UTC when the error text matches `daily` or `resets at 00:00`, and otherwise for 10 minutes. A per-minute 429 therefore currently gets the 10-minute rest.
- Chat's per-person limits (`src/limits.js`) are per chat task, not per model request: 20 tasks a day signed in (`TASKS_PER_DAY`), 10 a day for anonymous visitors (`ANON_TASKS_PER_DAY`). A task makes several model calls, so these do not bound the 100 requests. Wolf has no per-consumer share of the 100 requests. The Workers AI fallback has its own limits: 300 a day for everyone (`WORKERS_AI_PER_DAY`), 40 per signed-in person and 10 per anonymous visitor. Those limits do not cover wolf.
- Translate (`translate.flisk.si`, a local clone of `translate-fix`) is anonymous and public. It has no login and no per-caller limit. It calls Workers AI through its own `AI` binding with `@cf/mistralai/mistral-small-3.1-24b-instruct`, and falls back to `@cf/meta/llama-3.1-8b-instruct-fast`. It caches each answer for 24 hours. Its `wrangler.toml` notes that its neurons are shared with search.flisk.si and chat.flisk.si. Chat's `src/model.js` comment says the `llama-3.1-8b-instruct-fast` model was hidden from the Workers AI catalog and that its fp8 twin is set for deprecation on 2026-11-20. Whether that date applies to the fast model is not verified. Translate's actual Workers AI failure cause has not been checked against its logs in this run.
- ADR 0002 says a `platform` key stays in its own service's vault and never enters the connectors vault. ADR 0005 says a spend action waits for a human approval. A chat turn cannot wait for that approval, so a spend action cannot serve chat.

## Decision

1. **Consumers.** Chat is the only consumer of inference. It calls inference.flisk.si directly, through the `INFERENCE` binding and `INFERENCE_KEY`, as it does today. No `inference` connector is added now. ADR 0114 stays Proposed as the record of the connector shape, to be built only if a second server-side consumer needs the free model. ADR 0115 stays the auth record. Translate does not call inference. The chat-only model path is the exception to ADR 0100 that ADR 0114 records.

2. **Gateway switch.** `CONNECTORS_GATEWAY` governs connector reads and sign-out revocation (ADR 0007) only. It does not govern inference. Turning it off changes no model path, and turning it on changes none either. Inference has no kill switch tied to the gateway. Any kill switch for model calls is a separate chat setting.

3. **Guests.** A guest (`anon-` login) gets the same direct wolf path as a signed-in visitor, but only within a guest share of the 100 requests a day. Chat must enforce that share before launch of wider traffic. Guests never reach the gateway. Chat's per-task limit (10 a day for an anonymous visitor) is a starting bound, not a request bound. A request-level share (for example 30 wolf requests a day for guests) is a proposal. The owner must confirm the number. Signed-in visitors keep a reserved part of the 100 that guests cannot use up.

4. **Caps and rate limits.** Chat counts model requests per person and per guest, not only tasks, using the atomic store that ADR 0115 requires; no separate limiter is added. Chat keeps a reserved share of the 100 requests a day for signed-in visitors. The 30-per-minute limit is not relied on. Proposed: a per-minute 429 gets a 60-second rest, not 10 minutes. This is a proposed change to `wolfRestUntil`, and it needs the actual inference 429 text, which is unverified. A daily-cap 429 keeps the rest until 00:00 UTC. Retries back off and do not multiply the count.

5. **Fallback.** When inference is capped or down, chat uses the existing `modelFrom` chain unchanged: OpenRouter free models, then Workers AI, then Vercel if capped, then Pollinations. A 429, a limit error (`explainModelError` kind `limit`) or a 5xx moves to the next step. Pollinations is the last step and uses no neurons. Workers AI is not made the primary fallback. It draws on the same neuron allowance as inference, so it can fail at the same time.

6. **Translate.** Translate stays on its own Workers AI binding. It does not call inference, because the public, anonymous translate endpoint would spend chat's shared 100 requests a day. Before it is restored, its Workers AI failure must be read from its Worker logs. If the cause is neuron exhaustion, translate is disabled with a clear message until it has its own neuron budget and a per-caller limit. If the cause is a bad model name or binding (for example the `llama-3.1-8b-instruct-fast` fallback), that is fixed on translate's own track. Translate is not routed through inference in either case.

### Rejected alternatives

- **Build an inference connector now (kind `platform`, actions `models` and `chat`), as ADR 0114 proposes.** A gateway hop adds latency to every answer, the gateway is JSON only (ADR 0003), and a chat spend call cannot wait for ADR 0005's approval. It adds a second path to the shared cap for no benefit yet.
- **A generic `chat` action marked `read`.** The call spends the shared allowance, so the label would be false, and it would skip the approval ADR 0005 requires.
- **Inference as a `kind: "none"` connector.** ADR 0006 lets guest tokens call `none` actions, so anonymous visitors could drain the shared 100 requests a day with no per-user limit.
- **Per-user inference keys (`user-key` kind).** The cap and neuron budget are global, so per-user keys give no protection and push key handling onto users.
- **Route translate through inference.** It adds load to a 100-a-day cap that chat already uses, and it would couple translate's outage to chat's.
- **Stream model answers through the gateway.** The gateway is request/response JSON only (ADR 0003). Chat keeps streaming on its direct path.
- **Move chat onto the connector now.** Chat needs streaming, and it already holds its key in its own environment.
- **Route chat's own answers through the gateway for quota control.** It adds latency with no quota gain.
- **Workers AI as the primary fallback for inference.** It draws on the same 10,000-neuron allowance, so falling back during an inference cap would drain the neurons already in short supply.
- **Unbounded fallback to Workers AI when inference is capped.** It would bypass the neuron budget rather than respect it. Only the capped `WORKERS_AI_PER_DAY` path is allowed.
- **Raise the inference cap or move to a paid plan now.** It costs money, needs the owner's approval, and the budget split is cheaper to fix first.
- **Guests on wolf with no share.** One bot could use the whole day's cap within minutes.

## Consequences

Risks:

- Shared cap exhaustion: 100 model requests a day and 5,500 neurons a day are global across all keys. One heavy caller, including guests, can exhaust them for everyone until 00:00 UTC. Chat must enforce a guest share and a reserved signed-in share before any wider traffic.
- Requests, not tasks: a task makes several model calls, so 100 requests is only about 10 to 20 tasks. Capacity estimates must count requests. The per-call count has not been measured.
- Fallback drains the same pool: Workers AI and inference share the 10,000-neuron allowance, so the fallback can fail together with wolf. Pollinations is the only step that uses no neurons.
- Neuron over-subscription: inference's 5,500-neuron cap, plus chat's Workers AI share, plus other Workers on the same account, may exceed the 10,000 allowance. The sum is not measured. Over-subscription is one possible cause of translate's failure, not a confirmed one.
- Per-instance rate limit: the 30-per-minute limit is held in memory per Worker instance, so the real rate can be higher. Any budget based on it is best effort.
- Shared key exposure: `INFERENCE_KEY` is a Worker secret in chat. Each holder widens exposure, and rotation means updating every holder. Raw upstream error text can reach the page through `explainModelError` (up to 220 characters). It must be redacted (ADR 0115).
- Open beta: inference allows open GitHub sign-in, so anyone can spend the global cap unless `flisk-inference` adds an allow-list or a per-key quota.
- Doc drift: the inference README says no streaming and 1,024 output tokens. Chat streams and asks for 2,048 (flisk-inference#74). The output cap and the request costs depend on which is true, and `flisk-inference` was not read in this run.
- Coupling: if translate were routed through inference, one outage would hit both. Keeping translate separate avoids this, but translate stays down until its own failure is fixed.
- Gateway address: chat's gateway calls `connectors.flisk.si` by its public address, which is the same zone. Whether error 1033 applies there is not verified. The `INFERENCE` binding is kept for wolf as before.
- Unverified: translate's Workers AI failure cause, the `flisk-inference` streaming and output-cap behaviour, whether chat's `INFERENCE` binding is live in production, whether the production inference Worker has `OPENAI_API_KEY` set (ADR 0115), and the inference 429 text that the proposed 60-second rest depends on.

Open gaps:

- The guest share and the signed-in reserved share of the 100 requests are proposals. The owner must set the numbers.
- Chat has no per-request counter for wolf today. The counter must be atomic (ADR 0115), or chat must fail closed when it is unavailable.
- The 60-second rest for a per-minute 429 needs the real inference error text.
- Translate needs its own neuron budget and a per-caller limit before it is restored.
- ADR 0005 does not allow unattended spend through the gateway. A future build or code consumer that needs the free model without a human would require amending ADR 0005 first.
- Gateway surface: ADR 0003 fixes three gateway operations (`list_connections`, `describe`, `call`) and does not name revoke-all, while ADR 0006 names `/api/connections` and `/api/call`, and ADR 0007 names `POST /api/revoke-all`. Decision 2 assumes sign-out revocation stays on the gateway. The owner must reconcile ADR 0003 with ADRs 0006 and 0007.
