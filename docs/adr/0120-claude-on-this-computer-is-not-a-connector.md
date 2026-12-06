# 0120. Claude on the person's own computer is not a connector

Status: Superseded by [0121](0121-claude-on-this-computer-is-a-connector.md)

## Context

A person can use their own locally signed-in Claude in Flisk apps (for example flisk-code). The path is owned by flisk-inference: its apps ask inference for the login row, and a small local bridge on the person's computer (`127.0.0.1:17821`, `POST /v1/chat`, plain chat, no tools) answers. See flisk-inference ADR 0001 (inference owns every AI login) and ADR 0002 (Claude login runs on your computer). Inference ADR 0001 already names this repository as a considered and rejected option.

## Decision

No connector is added for this path, and the gateway is not in the request path. A connector entry here would describe a service the gateway calls, and none of that fits:

- The gateway runs on Cloudflare and cannot reach `127.0.0.1` on a person's computer. A connector for it would imply that a server can reach the person's machine.
- The gateway answers with whole JSON and has no streaming (ADR 0003). Chat needs streamed tokens.
- A Claude login must never be stored or sent to a Flisk server. The vault (ADR 0007) would be the wrong place for any part of it, and a connector with an auth kind (ADR 0002) would suggest otherwise.
- ADR 0119 rule 3 puts local apps with no shared network API out of scope. The bridge is such an app.
- ADR 0114 and 0115 already keep model calls out of the gateway.

## Consequences

- The catalog, the ecosystem picture and `validate.mjs` stay unchanged.
- If the bridge ever becomes a remote, shared service with a network API, this decision must be revisited under ADR 0119 rule 1.
