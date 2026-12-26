# 0124. The reusable thread UI lives here

Status: Accepted by the owner (2026-12-26)

## Context

Flisk Code draws an agent's work as turns, grouped tool calls and subagent cards. Other apps need the same view.
This repo already holds what apps share (`client/`).

## Decision

1. `ui/thread/` holds the thread components, their pure functions and their CSS, with React and Astryx as peer
   dependencies and no import from another repo.
2. For now it is a copy of flisk-sh/code. `ui-copy.mjs` reports differences when run by hand. It is not in CI.
3. The gateway does not change.

## Consequences

- Another app can use the thread without copying it again.
- Until Code imports the kit, a change must be made in both places.
- The peers are optional, so an app that only uses the parsers installs nothing more.
