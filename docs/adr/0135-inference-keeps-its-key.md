# 0135. Model calls to inference keep their own key

Status: Accepted (2026-12-22). Settles the exception that [0115](0115-inference-connector-auth.md) and [0127](0127-service-tokens-fs1.md) leave open. [0129](0129-service-tokens-are-jwt.md) does not apply to it.

## In short

![Before and after are the same: chat, learn, bot, founder and grow each hold INFERENCE_KEY and call inference.flisk.si; a signed JWT is not used because guests have no login](0135-inference.svg)

- chat, learn, bot, founder and grow keep calling `inference.flisk.si` with their own `INFERENCE_KEY`.
- No JWT for model calls. Nothing changes for people.
- The exception is now a decision, not an open gap.

## Context

Service-to-service calls to `fleet` use signed JWTs (0127, 0129). Five services still call `inference.flisk.si` with a stored key (checked 2026-12-22 by code search of `INFERENCE_KEY` in flisk-sh): `chat`, `learn`, `bot`, `founder`, `grow`. The owner asked whether they should use JWTs too.

How inference works today (`flisk-sh/flisk-inference`, `services/app/web/src/portal.ts`):

- A person signs in with GitHub and makes a key. The key is stored as a hash. Up to 10 keys each. One key can be revoked alone.
- Limits are counted per key (per minute, per day) and for all keys together (a daily cap and a neuron budget).
- It also has a keyless path for guests, `POST /v1/guest/messages`, with its own small limits. A web page cannot call it.
- Streaming works (SSE).

What a JWT would need (0127): a person (`sub`) who signed in. A signed-out guest has no login, so no service can sign for them. `chat` hit the same wall in chat#1111.

## Decision

Keep `INFERENCE_KEY`. Inference does not accept service JWTs.

- Each caller holds its own key as a Worker secret. The key is never put in the connectors vault (0002, 0115).
- Replacing a key stays manual: make a new key in the inference portal, set the secret, revoke the old key.
- The limits and redaction rules in 0115 and 0116 stay.

## Options

- **A. Keep the key (chosen).** Works today. Per-key limits and revoke already exist. Guests work. No code to write. The key does not expire.
- **B. JWT for signed-in people, key for guests.** Two ways to prove who you are on inference, more code in five repos, and the key still has to exist. People see no change.
- **C. JWT for everything, with a service identity for guests.** One way only, but guests need a new rule and about five pull requests. Quota is global anyway (0115), so it gains no protection.
- **D. An inference connector.** Already rejected in 0116.

## Consequences

- A leaked key spends the shared daily allowance until someone revokes it. Revoking one key does not touch the others.
- The key does not expire. If that matters later, option B can be reopened in its own ADR.
- `flisk-sh/secrets` ROADMAP step S6 (inference keys) drops out: nothing to build.
- 0115 and 0116 stay Proposed for their other parts (guest share, counters, redaction).
