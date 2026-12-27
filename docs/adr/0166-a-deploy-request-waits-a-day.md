# 0166. A request to deploy waits a day for the person's yes

Status: Proposed (2026-12-27). Changes the 10 minutes of [0005](0005-write-and-spend-need-approval.md) for named actions only. Part of [0164](0164-work-that-needs-no-computer-of-the-owner.md).

## In short

- An agent often finishes when the person is asleep or away. Its request then ends after 10 minutes, and the agent has to ask again.
- A request to deploy with Ship, or to stop an app, waits up to 24 hours. Every other change keeps its 10 minutes.

## Context

0005 chose 10 minutes because an old yes is a risk: the world may have changed since the agent asked. It accepted that slow approvals must be asked for again. That works while the person sits next to the agent. Agents now work for hours alone, and the owner answers from a phone when there is time.

[0148](0148-hands-on-a-computer.md) proposes the same for tasks: a question lives as long as its task.

## Decision

1. **An action may say how long it waits**: `"waits": "1d"` in its connector file. Without it, 10 minutes. No other value is allowed for now.
2. **Only `ship.deploy`, and `ship.stop` when it exists** ([0169](0169-more-ship-actions-for-agents.md)). An action that spends money, sends something or changes other people's data never gets it. The check of the connector files refuses `waits` on `spend`.
3. **The page says how old a request is**: "Claude asked 5 hours ago".
4. **What could have changed is asked again.** `checkWrite` ([0158](0158-a-deploy-that-cannot-work-is-not-asked-for.md)) runs once more when the person presses Approve. If the deploy cannot work now, they read why.
5. **The same request twice is one request.** If an agent asks for the same change while the first one waits, it gets the id of the first.
6. **At most 5 long requests wait for each connection.** A sixth is refused with that reason.
7. **Disconnecting the agent, or removing the connector from it, ends its waiting requests.**

## To build with care

- `request_status` counts "it did not finish" from the time the change was **asked** for (15 minutes). With a yes after hours it would report a failure at once. The row needs a second time: when it was approved.
- A waiting row does not say which connection asked. Points 5 to 7 need that.
- The list of waiting changes, approve, refuse and the status each compare with 10 minutes. They have to use the same function.

## Options

- **A. A longer wait for named actions (chosen).**
- **B. A longer wait for everything.** An old yes to "close this issue" or "send this message" can do harm.
- **C. A yes in advance: "this agent may deploy this repository".** No waiting at all. But a text that the agent reads could then put something online without anybody looking. Look at it again after a month of A.
- **D. A message to the phone for each request.** Useful, and it can come on top. It needs its own decision: where it goes and what it may say.

## Consequences

- **The person approves the repository, not one version of it.** Ship deploys the newest commit at the moment of the yes. This is true today, but in a day more can change than in 10 minutes. The page says "the newest version of octo/shop".
- An approved request to stop may stop an app that was deployed again since. The page shows the age, and the person decides.
- Requests stay in the database for longer before they end.
