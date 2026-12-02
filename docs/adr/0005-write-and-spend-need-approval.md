# 0005. Write and spend actions need the user's approval first

## Context

`access: "write"` changes something at a provider (close an issue, stop a host). `access: "spend"` may cost money (start a computer, a Places search billed to Flisk). An app that acts on a model's request can run these without the person seeing them. A prompt injection in a page or a file read by the model is enough to trigger one.

`docs/plan.md` already says `write` needs the user's yes. The gateway has to make that true, not leave it to each app.

## Decision

- A `call` for a `write` or `spend` action does not run. It creates a pending action and returns `202 {"pending": {"id", "connector", "action", "args"}}`. Creating a pending action needs scope `write` or `spend` on the app token.
- The user approves it through the app's own UI. That approval is `POST /api/pending/<id>/approve`, with an app token that has scope `approve` and the same login. It runs the action once and returns `200 {"result": ...}`.
- A pending action is bound to a hash of its args (`args_hash`). Approval re-hashes the stored args and refuses a mismatch.
- A pending action expires 10 minutes after creation (`410` when expired or used) and is single use. The `pending.status` column starts as `waiting`. Approval moves it to `running` when it claims the row, then to `done` when the call answers 200, or to `failed` when the call is refused, not wired or errors. A row that is still `waiting` when approval comes after 10 minutes moves to `expired`.
- Only the user's approval can cause the provider call. The model cannot approve, and an app token with scope `read` cannot approve.

## Consequences

- Every write and spend has a record: who asked, what args, when it was approved.
- An app must show the pending action and the args before it asks the user to approve. The gateway cannot check that UI, so app reviews must.
- A slow human approval can exceed 10 minutes. The action then has to be asked again. This is accepted: a stale approval is a risk, not a convenience.
- Scheduled or unattended runs cannot write or spend through the gateway. That is intended.

Status: Accepted
