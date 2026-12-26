# 0118. Add the secrets connector

Status: Rejected by the owner (2026-12-26). The secrets service is not built. Open it again when it is

## Context

secrets is a planned Flisk service for simple, secure storage of a person's API keys and secrets, built on Cloudflare (design ADRs live in the `secrets` repository, not built yet). People and programs will store, version, rotate and read secrets there.

Agents and Flisk products need two things from it: to know what secrets exist (names, projects, versions, expiry), and to ask for a change that a person approves. They must not be able to read a secret value just because they hold a connector token.

This repo already has a vault of its own (ADR 0007): it seals the grants that connectors use at providers (OAuth tokens, pasted keys). That vault is for connector grants. secrets is a product people use directly, with its own projects, roles and audit log. They are two systems and this ADR does not merge them.

Precedent: the `github` connector has `git_credential`, which returns a secret, and the gateway refuses it for any outside caller (see `connectors/github.json`).

## Decision

When secrets exists, add one connector file, `connectors/secrets.json`, with `kind: "oauth"` through `login.flisk.si` (`connect: "secrets"`), following `connectors/thor.json`. The signed-in Flisk Account is the identity. The connector holds no secret of its own.

Actions:

- `list_secrets` (read): names, project, environment, current version, created, rotated and expiry. Never values.
- `get_secret_meta` (read): the same for one secret, plus who may read it.
- `list_audit` (read): the audit trail for one secret or project.
- `put_secret` (write): create a secret or add a new version. Waits for a person's approval (ADR 0005). The `summary` names the secret and project but never shows the value.
- `rotate_secret` (write) and `delete_secret` (write): approval required, `summary` required.

Not offered through the gateway: `reveal_secret`. A secret value never travels through the connectors gateway, a pending action or the audit log of this repo. Programs that need a value use secrets's own scoped, short-lived token (secrets ADR on machine access), straight to secrets.

`put_secret` takes the value only as a reference to a value the person already entered in secrets's own page (a one-time upload handle), so a model never sees or types a secret.

## Consequences

- An agent can answer "which keys expire this month" and prepare a rotation, and a person approves it. It cannot read a key.
- The catalog entry is added in a pull request here that is linked from the secrets release pull request, and it is merged only after the secrets origin answers (ADR 0119, rule 1). Until then this ADR is the only change.
- Two vaults exist by design. If they should share one key hierarchy later, that is a new ADR, not an edit to ADR 0007.
- Risk: a `summary` that leaks a value. `validate.mjs` should refuse any capability input named like `value` or `secret` on this connector, as it does for prices on `commerce`.

Open: which scopes the app token needs for the approval step, and whether `list_audit` may include the caller's IP.
