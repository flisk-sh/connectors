# 0123. Each app has its own limits

Status: Accepted by the owner (2026-12-26). Adds to [0006](0006-app-tokens-fa1.md).

## Context

An `fa1` token carries the scopes its app chose, and connections belong to a login and are shared by every app. Each app should have only what it uses.

## Decision

1. `worker/src/app-policy.js` lists, per app: the scopes it keeps, the connectors it may call, and the connectors it may connect. An app not listed may do nothing.
2. `chat` keeps everything. `account` may list, connect and revoke, and runs no action. `build` and `code` start with listing only.
   Every listed app may also run the reads a signed-out guest may (kind `none`, or marked `public`).
3. `POST /connect/<name>/start` is accepted only with the `Origin` of the app that signed the token.
4. Connections stay shared: connect once, use in every app that is allowed that connector.

## Consequences

- Giving an app a new connector or scope is a code change here.
- A connect start from a local or preview host of an app is refused.
