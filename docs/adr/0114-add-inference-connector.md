# 0114. Defer the inference connector

Status: Accepted by the owner (2026-12-26): no inference connector. [0135](0135-inference-keeps-its-key.md) lists who calls inference today

## Context

Inference (inference.flisk.si) is Flisk's free, shared model service, backed by the `flisk-sh/flisk-inference` Worker. It serves one public model, `flisk-wolf`, through an OpenAI-compatible `/v1` API (`POST /v1/chat/completions`, `GET /v1/models`). Its README says: 30 requests a minute per key, counted in each Worker instance's memory (best-effort), 1,024 output tokens, and no streaming. Its caps are a shared 100 model requests a day (`DAILY_LIMIT`) and 5,500 neurons a day (`DAILY_NEURONS`), drawn from the account's 10,000-neuron Workers AI allowance that other Flisk Workers also use.

Chat (`flisk-sh/chat`) calls inference today. `src/model.js` (`oneModel`) sends requests to inference.flisk.si with a shared `INFERENCE_KEY`, through the `INFERENCE` service binding (chat's comment records that a direct fetch to a same-domain Worker fails with error 1033). Chat streams answers from the free model (`onDelta`, citing flisk-inference#74) and requests 2,048 output tokens for the free model. Chat reaches the connectors service through `src/connectors-gateway.js`, behind `CONNECTORS_GATEWAY`.

Two facts conflict and are not yet settled: the inference README says no streaming and 1,024 output tokens, while chat's code streams and asks for 2,048. This ADR does not resolve that conflict; it is listed under Consequences.

Translate (`translate.flisk.si`, a local clone of `translate-fix`) is down because its Workers AI call fails, and it draws on the same shared allowance. Its code was not read for this ADR, so its failure cause is taken from the design note only.

Connector rules that bound the decision: ADR 0001 (the connectors service owns every connector and holds every user grant), ADR 0002 (connector kinds; a `platform` key stays in its own service's vault and never enters the connectors vault), ADR 0003 (a fixed three-operation gateway surface), ADR 0004 (reads really read), ADR 0005 (write and spend actions need the user's approval, and a spend call does not run until the user approves it), ADR 0006 (app tokens; a guest token may call only `kind: "none"` read actions), ADR 0007 (vault).

ADR 0100 moves connector clients out of chat. Chat's model calls (inference, OpenRouter, Workers AI, Vercel, Pollinations) are not connectors and ADR 0100 does not list them, so they stay in chat. This ADR relies on that exception, which the owner should confirm.

A design note proposed an `inference` connector. Three separate analyses were reconciled for this ADR. They agree that the shared allowance is the binding constraint, and they disagree on whether a gateway connector is worth building now.

## Decision

No inference connector is added now. Chat keeps calling inference.flisk.si directly through its own `INFERENCE` binding and `INFERENCE_KEY` (`src/model.js`). The Flisk-owned key and the shared caps already live there, and chat is the only consumer that has a live user turn.

The gateway does not carry model calls at this time. The reasons:

- Chat answers need token streaming and low latency. The gateway is request/response JSON only (ADR 0003), and a gateway hop adds a round trip to every answer.
- ADR 0005 requires a human approval before a spend call runs. A chat turn cannot wait for a 10-minute approval, so a spend-class `complete` action would serve no chat turn.
- A `read` label would be false. The call costs shared neurons and counts against a global daily cap, so it is a spend action under ADR 0005.

The shape below is recorded for the case where a second server-side consumer (build or code) needs the free model through the gateway. It is not built by this ADR.

If built, the shape is one `kind: "platform"` connector, `inference`, with origin `https://inference.flisk.si`, and these actions:

- `models`: `GET /v1/models`, `access: "read"`.
- `chat`: `POST /v1/chat/completions`, non-streaming JSON, `access: "spend"`.

Output is capped at 2,048 tokens to match chat's current request; the inference side's real cap is an open gap. The model is fixed to `flisk-wolf`; a caller cannot choose the model, the URL or the stream flag. Where the connector's key is held is not decided here. ADR 0115 keeps it out of connectors `platformEnv` and out of the connectors vault, so a later ADR must name the holder before this connector is built.

Rejected alternatives:

- A generic `chat` action in the gateway as a `read` action. The call spends the shared allowance, so the label would be false, and the approval it skips is the one ADR 0005 exists for.
- A `kind: "none"` connector. ADR 0006 lets guest tokens call `none` actions, so anonymous visitors could drain the shared 100 requests a day, with no per-user limit.
- A `user-key` connector, where each user pastes a key. The cap and budget are global, so per-user keys give no protection, and they would push key handling onto users.
- Streaming through the gateway. ADR 0003 and the gateway are JSON only. Streaming stays in chat's direct path.
- A `models` or `catalog` action now. No caller needs it through the gateway; chat has its own model list.
- Routing translate through a connector in place of its failing Workers AI call. That adds load to a budget already at its limit. Translate needs its own budget or a fix to its own binding first.
- Moving chat onto the connector now. Chat needs streaming, and its key is already in its own environment.
- Routing chat's own answers through the gateway for quota control. Chat is the consumer that should keep the allowance, and the gateway would add latency without a quota benefit.

## Consequences

Risks:

- Shared allowance: the 100-request daily cap and 5,500-neuron cap are global across all keys. One heavy caller can exhaust them for everyone, which is what translate's outage shows. Caps are enforced only inside `flisk-inference`, so a new caller gets no extra cap and is not isolated from the others.
- Shared key exposure: `INFERENCE_KEY` is a secret in chat. Each new holder widens exposure, and rotation means updating every holder. A connector holding the same key would be one more.
- Coupling: translate and chat now share one outage path. The coupling chat already has is accepted; adding translate to it would make a single outage hit both.
- Open beta: `inference.flisk.si` allows open GitHub sign-in (`ALLOWED_LOGINS` is optional in the inference Worker). Anyone can spend the global cap. Mitigation is an allow-list or a per-key daily quota in `flisk-inference`, which is an inference-side change.
- Docs drift: the inference README says no streaming and 1,024 output tokens. Chat's code streams and asks for 2,048 (flisk-inference#74). One of them is stale. The README should be corrected before anyone builds from it, and the connector caps depend on which is true.
- Per-instance rate limit: the 30 requests a minute limit is held in memory per Worker instance, so the real rate can be higher. A budget based on it is best effort.
- Unverified: translate-fix's code, the deployed caps, and whether chat's `INFERENCE` binding is live in production. Only the local clone of `flisk-inference` and the ADRs were read, and nothing was run.

Open gaps:

- Whether `flisk-inference` streams and its real output cap, to be confirmed against its code and not only its README.
- Whether a budgeted, unattended spend class is needed. ADR 0005 as written forbids unattended spend through the gateway; if a build or code consumer needs the free model without a human in the loop, ADR 0005 must be amended first. That is a policy change, not part of this ADR.
- A per-consumer budget (for example a reserved share of the 100 requests a day for chat). This is required before any second consumer is added.
- Translate's Workers AI failure cause and fix. Translate is not part of this decision.

Before a connector is built, these must be done in order: (1) confirm inference's streaming and output-cap behaviour; (2) give translate its own budget or disable it while its Workers AI call fails; (3) decide the ADR 0005 question above; (4) add `connectors/inference.json` (kind `platform`, the two actions above) and the matching `validate.mjs` rules, which currently accept only the four kinds in ADR 0002 and do not check per-consumer budgets; (5) only then route a second consumer through it.

Translate calling inference through a service binding is not proposed here. ADR 0116 keeps translate off inference; that choice is not verified against translate-fix's code.
