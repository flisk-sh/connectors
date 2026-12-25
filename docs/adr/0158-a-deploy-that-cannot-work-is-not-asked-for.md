# 0158. A deploy that cannot work is not asked for

Status: Accepted (2026-12-25, by the owner). Adds to [0130](0130-add-ship-connector.md). Ship's side is its ADR 0041.

## In short

- Before a deploy waits for the person's yes, the gateway asks Ship whether it could work.
- Without a free provider, or with a repository Ship cannot read, the agent and `flisk ship` hear that at once, with the page where the person can fix it.

## Context

A new person has no provider. Their agent asked for a deploy, they approved it, and only then Ship refused it. The same happened with a private or misspelled repository. The yes was used up, and they had to start again.

## Decision

- The `ship` adapter gets a `checkWrite`, as the `linear` and `slack` adapters have. It calls `GET /api/projects?deploy=owner/name` with the action `project_list`, which the gateway may already use.
- `needs: provider` answers 400 with "Connect a free provider and deploy it at https://ship.flisk.si/?repo=owner/name". That page connects the provider and goes on with the deploy.
- `needs: repo` answers 400 with Ship's own sentence.
- Any other answer, none at all, or a Ship that does not know the question yet lets the request through. The approved call asks everything again.
- `checkWrite` also gets the person's GitHub id, so Ship looks at the right account after a GitHub name changed hands.

## Options

- **A. Ask before the request waits (chosen).** One more call to Ship for each deploy an agent asks for.
- **B. Say it on the approval page.** The person would still have to come, only to read that it cannot work.
- **C. Tell agents to check first.** They can forget it, and nothing they can read says whether a provider is connected.

## Consequences

- An agent with the `ship` connector learns whether the person has a usable provider. It does not learn which one.
- The order of going live does not matter: each side works with the old version of the other.
- `flisk ship` needs no change: it prints the message it gets.
