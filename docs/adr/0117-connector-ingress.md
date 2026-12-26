# 0117. Connector ingress: a declared rule for inbound provider webhooks

Status: Rejected by the owner (2026-12-26). Nothing here is built. Open it again when a second provider has to call us

## Context

ADR 0003 gives the gateway exactly three operations (`list_connections`, `describe`, `call`), and every connector action runs through `POST /api/call`. Some providers do not work that way. They POST to a URL that Flisk chose and expect a fast answer. Two cases exist today, and neither fits the catalog:

- **Alexa** (ADR 0111, alexa section). Amazon POSTs each Echo request to `POST /alexa?key=...`. The key is a shared secret in the query string. `GET /alexa/voice` serves the signed mp3 that Alexa then plays. The adapter checks a timestamp (150 s) and a signature built from `ALEXA_KEY`, and it has a daily cap (`ALEXA_PER_DAY = 300`). The answer text comes from chat's Oracle. ADR 0111 defers the move: "no ingress rule in ADR 0002 yet", and step 3 is on hold.
- **GitHub App** (ADR 0102). GitHub POSTs deliveries to `POST /webhooks/github-app`, signed with HMAC-SHA256 in the `x-hub-signature-256` header. The route exists in `worker/src/webhooks.js`. It returns 404 unless `GITHUB_APP_ENABLED` is exactly `1`, checks the signature in constant time before it reads the body as JSON, and then calls the github-app adapter with `action: handle_webhook`. The route is hand-written, and the rules that protect it live only in that file and in review.

Both cases show the same pattern: the route, the verification, the flag, and the secret name are written by hand per provider. The catalog cannot say that a connector accepts inbound traffic, so `validate.mjs` cannot check the rules, and `describe` cannot show them. Each new provider repeats the review from scratch.

Inbound traffic is also the case where ADR 0005 matters most. A delivery is not a person's request. A valid signature proves who sent the bytes, not that a user wanted a write. ADR 0102 already proposes that a signed GitHub delivery counts as the approval for a write. ADR 0005 does not allow that, and no rule says who decides.

Reference reading: ADR 0002 (connector kinds, `platform` must have no actions today), ADR 0003 (the gateway surface), ADR 0005 (write and spend need approval), ADR 0111 (alexa), ADR 0102 (github, steps 5 and 6, and the webhook approval question), and `worker/src/webhooks.js`.

## Decision

Add an optional `ingress` block to a connector's catalog JSON. A connector may declare zero or more ingress routes. A connector with an `ingress` block and no `actions` is valid, and this changes ADR 0002, which must be amended in the same change (see Consequences).

Each route declares:

- `method`: `POST` or `GET`. Any other value fails `validate.mjs`.
- `path`: an absolute path under the connectors Worker. It must not collide with `/api/call`, `/mcp`, or another connector's route. The validator checks this.
- `flag`: the environment variable that turns the route on. It must be exactly `"1"` to serve the route. Off means `404` before the body is read, as in `webhooks.js` today.
- `verify`: one of a fixed set of kinds, each naming its secret by platform secret name:
  - `hmac-sha256` with `header`, `prefix`, and `secret` (for example `x-hub-signature-256`, `sha256=`, `GITHUB_APP_WEBHOOK_SECRET`). The HMAC runs over the raw body bytes. Compare in constant time.
  - `query-key` with `param` and `secret` (for example `key`, `ALEXA_KEY`). This kind exists only because a provider cannot send a header. It is listed as an exception below.
  - Any new kind needs an ADR amendment. A connector cannot ship its own verification code that runs before the checks.
- `action`: the adapter action that handles a verified event. It is an internal name, not a `call` target. The gateway never lists it in `describe`.
- `maxBodyBytes`: the body cap for this route. The default is 262144 bytes. A `Content-Length` above the cap gets `413` before any read. The reader also stops at the cap when `Content-Length` is missing.
- `rateLimit`: a per-route bucket per day for verified events (for example Alexa's `ALEXA_PER_DAY`), and a separate bucket per source address for failed verifications.

Order of checks, which the Worker enforces for every route:

1. Route exists and the flag is `"1"`. Otherwise `404`. Nothing is read.
2. Method matches. Otherwise `405`.
3. `Content-Length` within `maxBodyBytes`. Otherwise `413`. The read is capped.
4. Failed-verification bucket for this source is not exhausted. Otherwise `429`.
5. `verify` passes on the raw body. Otherwise `401`. Nothing from the body is parsed before this.
6. Verified-event bucket for this route is not exhausted. Otherwise `429`.
7. Parse the body and hand it to `action`. The adapter gets platform env only (as `webhooks.js` does today). It never gets the verification secret.

Pending actions. Inbound events never create a pending action by themselves, and never run a `write` or `spend` action directly. The reasons are ADR 0005 (a delivery is not the user's yes) and the fact that no logged-in user is present to approve. A route therefore has to pick one of the following, and the choice is written in its catalog entry:

- **read-only** (default). The action may read and may return data. It may not call a provider write.
- **pending**. The action may create a pending action for the owning user. The user approves it later through the app, with the normal approval path and `args_hash`. The event itself does not approve anything.
- **exempt**. The action may run a write directly with no pending action, because the route's entry names it as exempt. An exempt entry needs its own decision, recorded in an amendment to this ADR, that states the action, the risk, and who owns it. It is never the default.

Logging. Log the route name, the connector, the result code, the event type (for example `x-github-event`), and the provider's delivery id where there is one (`x-github-delivery`). Log the body byte count. Never log the query string, the signature header, the raw body, the `key` parameter, or the Alexa session or user identifiers. Request logging redacts the query string for `ingress` routes.

What chat keeps:

- Chat holds no verification secret for a connector route after cutover. The `ALEXA_KEY`, `ALEXA_SKILL_ID`, and GitHub App webhook secret move to the connectors Worker (ADR 0111 step 3, ADR 0102 step 6).
- During cutover, chat keeps thin forwarders for the old URLs (ADR 0102: 7 days). A forwarder does no verification. It proxies the raw body and the headers.
- Chat keeps the presentation layer and the `GET /voice` same-origin proxy (ADR 0111). Chat's Oracle for Alexa answers is out of scope here.

Options considered:

- **A. Declared ingress block with fixed verification kinds (recommended).** The route is data in the catalog, `validate.mjs` can check it, the rules above apply to every route, and a new provider needs only a new kind, reviewed in an ADR amendment. Risk: the fixed kind list can lag behind a provider, and the `query-key` kind keeps a secret in a URL.
- **B. Keep each route hand-written in `worker/src/webhooks.js`.** This is what exists today. It needs no new format and no validator work. Risk: the rules are enforced by review only, nothing shows a connector's inbound surface in its catalog file, and each route can drift on flag, body cap, and pending handling.
- **C. Generic ingress where each adapter supplies its own `verify` function.** This is the most flexible option, and it fits a provider with an unusual scheme. Risk: adapter code runs before the checks above, so a bug in one adapter's `verify` becomes an unauthenticated write path. Review burden is high, and the Worker can no longer state the rule in one place.

Recommendation: **A**. It keeps the rule in one place, lets `validate.mjs` refuse a route that breaks it, and gives chat and the gateway the same answer about what a connector accepts. B is acceptable as an interim for GitHub only if the pending choice (below) is settled first.

Exception. `query-key` puts a shared secret in the URL. Query strings reach access logs and provider dashboards, so the secret must be rotated if it is ever seen there. It is accepted only where the provider cannot send a header (Alexa), and only with the logging rule above. A new connector may not use it without an amendment.

## Consequences

- ADR 0002 changes: `platform` (and `none`, if it has an ingress) may have no `actions` when it has an `ingress` block. `validate.mjs` must allow this and refuse an ingress block with no verify kind, no flag, a path collision, or a method other than `POST` or `GET`. Those validator changes ship with the amendment, not before it.
- ADR 0111 step 3 (alexa) and ADR 0102 step 6 (GitHub webhook cutover) can be planned once this is accepted. Both stay on hold until then.
- GitHub's current proposal (ADR 0102, Consequences: "the signed GitHub delivery is treated as the approval") is not accepted by this ADR. It would be an **exempt** entry, and needs its own decision.
- A route that is off returns `404` before any read. This is the same behaviour as `webhooks.js` today, now written as a rule.
- Adding an ingress route changes the connector's public surface. Reviewers see it in the catalog diff, and `validate.mjs` checks it on every PR.
- Per-route rate limits need a store. The current daily counters use `LIMIT_CACHE`. Whether they are durable enough for a fail-closed limit is not checked here.

Risks:

- The `query-key` exception keeps a secret in an access log somewhere. Rotation is the only remedy.
- Pending actions created from an event wait for a human. A slow approval can expire the pending action after 10 minutes (ADR 0005), so an event-originated write may need to be asked again.
- Exempt entries are the widest hole. Each needs an owner and a review date.

## Open questions

1. Can Alexa's skill endpoint be verified without a query key, for example with the request signature and timestamp alone? The current design assumes the key stays.
2. For a `pending` route, who is the owner of the pending action when the event names a GitHub installation or an Alexa user rather than a Flisk login? Is it the connection owner recorded in the vault?
3. Should ingress routes live on `connectors.flisk.si` only, or may a connector use its own subdomain (for example a webhook host the provider can be pointed at without a path)?
4. Default `maxBodyBytes`: 256 KiB is a guess. Should Alexa and GitHub use different caps, and do the provider limits support that?
5. Replay protection: GitHub's delivery id and Alexa's 150 s timestamp window are not the same mechanism. Should the ingress rule require a replay check for each `verify` kind, or leave it to the adapter?
6. Does the `LIMIT_CACHE` counter need a durable store for the daily caps, or is best-effort acceptable for the failed-verification bucket?
7. Which ADR records the GitHub webhook exemption decision, and who signs it off?
8. Should `describe` list ingress routes (read-only, for operators) or hide them entirely, since they are not actions (ADR 0003)?
