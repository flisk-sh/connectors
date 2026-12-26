# 0125. Add a link-preview connector

Status: Accepted by the owner (2026-12-26)

## Context

link-preview.flisk.si answers why a shared link looks broken in chat and social apps. It is public, keyless and read
only: `GET /api/check?url=...&fresh=1` returns JSON, and `/mcp` serves the same check as the `check_link_preview` tool.
ADR 0119 asks for a connector here once the service's public origin answers. It does.

## Decision

- `connectors/link-preview.json`, `kind: none`, one read action `check`. No adapter: the generic GET transport calls
  the JSON API.
- The gateway reaches it through the `LINK_PREVIEW` service binding (the Worker `link-preview`), as for citable and
  ranker, because a Worker cannot fetch a sibling Worker on the same zone by its public address.
- `fresh` is `0` or `1`, default `0`.

## Consequences

- No key, grant, vault entry or approval is involved.
- The answer holds text written by the checked page. The gateway wraps it as untrusted data.
- The service limits uncached checks per client address. A binding call carries none, so every gateway caller shares
  one allowance (60 an hour per isolate). If that is too little, the fix is in the service or in an adapter.
- The binding needs the `link-preview` Worker to exist when the connectors Worker is deployed.
