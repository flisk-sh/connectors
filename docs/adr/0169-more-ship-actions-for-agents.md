# 0169. The ship connector can look, list deploys, name missing secrets and stop

Status: `look` is accepted (2026-12-27, by the owner). `stop` was accepted in [0178](0178-an-agent-reads-apart-and-reaches-business-and-pages.md) and is built. `deployments` and `secrets` are proposed. Adds to [0130](0130-add-ship-connector.md). Ship's side is its ADRs 0052, 0053 and 0054. Part of [0164](0164-work-that-needs-no-computer-of-the-owner.md).

## In short

- An agent can deploy with Ship, but it cannot see if the page opens, what was deployed before, or which secret is missing. It cannot stop what it started.
- Four actions close that: three reads, and `stop`, which waits for a yes.
- Values of secrets, provider keys, short names and deleting stay on Ship's page.

## Context

0130 began with three actions on purpose and left out "secrets, provider keys, short names, stop and delete". A cloud agent then met these limits:

- Its network refused `*.app.flisk.si`, so it could not open the page it had deployed.
- An app that needs a secret fails to start. The agent reads that in the log, but can only tell the person in words where to go.

## Decision

| Action | Effect | What it does | Ship |
| --- | --- | --- | --- |
| `look` | read | What a visitor gets at the app's address now: status, title and the beginning of the text | 0052 |
| `deployments` | read | The last 10 deploys of a project: time, state, commit, reason of a failure | 0053 |
| `secrets` | read | The **names** of the saved secrets. With `needs`, also which of those are missing, and a link to the page where the person fills them in | 0054 |
| `stop` | write | Stops what the project runs on and keeps the project. Waits for a yes: "Stop octo/shop. Its page goes offline until it is started again" | 0053 |

- **Each action is its own right at Ship.** The gateway gets the four new actions in Ship's caller list and nothing else.
- **What `look` returns is written by the deployed app.** It is marked as data, as the log is. Hidden and control characters are removed.
- **`secrets` never takes or returns a value.** If an agent sends anything that looks like a value, the call is refused before it is stored. The gateway's record holds no arguments.
- **Starting again is `deploy`.** No action of its own.
- An older Ship refuses the new actions, so Ship goes live first. Each action can go live alone.

## Options

- **A. Four actions with their own rights (chosen).**
- **B. Everything Ship's page can do.** Then a model could ask to delete a project or replace a key, and one wrong yes could not be undone.
- **C. Let cloud agents open `*.app.flisk.si`.** It replaces only `look`, and only for the person who changes that setting. It is worth doing in any case where a real browser is needed.

## Consequences

- An agent that has `ship` ticked today gets the new reads without a new tick. They show no more than the person's own Ship page. The person still says yes to `stop`.
- If the gateway's key leaks, somebody could also stop apps and read the names of secrets, until the key is replaced.
- `flisk ship` can use the same actions later. That is flisk-cli's change.
