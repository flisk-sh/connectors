# 0004. Reads really read

## Context

The catalog marks an action `access: "read"`, but a GraphQL endpoint accepts any document in a POST body. A caller that sends `mutation { ... }` to a read action would change provider data while the audit log says "read". Before this ADR, `commerce` had GraphQL reads with no pinned operation, and linear's reads named none either. The validator checked the name of an operation only for commerce, and only for names that look like a mutation.

Thor's read tools (`query_graphql`) take a caller-written query. A read label on those tools is only true if the server refuses anything that is not a query.

Some returned data carries credentials (`host_get` returns a host's credential). A model that receives that output could repeat it.

## Decision

- Every GraphQL read names `input.operation`, a query name pinned in the catalog. This applies to every service. Linear's reads are named `MyIssues` and `GetIssue`. Thor's MCP reads are named `ListProjects`, `DescribeSchema` and `AdminQuery`.
- The pinned name is enforced, not only documented. A caller may repeat it; a different `operation` is refused 400 before any upstream call, and the pinned value is the one sent upstream (Thor's pass-through reads, `worker/src/adapters/thor.js`).
- The gateway refuses, with 400, any caller-chosen GraphQL document on a read action that matches `\b(mutation|subscription)\b` (case-insensitive).
- A REST read must match a catalog `http` path. A caller cannot add a path or a method.
- An action with `returnsSecret: true` is never exposed through the gateway. It is listed in the catalog for people, and `call` returns 403 for it.
- `validate.mjs` refuses a GraphQL read without `input.operation`, and refuses an operation name that looks like a mutation.

## Consequences

- Read actions are now checkable from the catalog alone. A reviewer can see which operation runs.
- Thor's `AdminQuery` still takes a caller query, because the Admin reads need one. Its safety rests on the mutation refusal above and on Thor's own refusal of mutations on that tool. This is the weakest link and a candidate for a pinned query later.
- Adding a new read means naming a new operation in the catalog. This is a small cost, and the reason for it is that reviewers can see what a read does.
- Credential-bearing reads stay out of the gateway until a use case needs them. The gateway does not offer a way to get them.

Status: Accepted
