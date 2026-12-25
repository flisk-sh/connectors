# 0156. A person can refuse a change

Status: Proposed (2026-12-25). Accepted when the pull request that builds it is merged. Adds to [0005](0005-write-and-spend-need-approval.md), [0154](0154-an-agent-learns-what-happened-to-its-change.md) and [0155](0155-a-tool-that-says-what-happened-to-a-request.md).

## In short

- Next to "approve", a person can say "no" to a change that an agent asked for. It then never runs.
- The agent learns that it was refused, instead of waiting until the 10 minutes are over.

## Context

The page `account.flisk.si/waiting` has one button for each change: Approve. Somebody who does not want the change can only leave it. It stays on the page for up to 10 minutes, where it can still be approved by mistake, and the agent cannot tell "no" from "has not looked yet".

## Decision

`POST /api/pending/<id>/refuse` ends a waiting change. It answers `{"refused": true}`.

- **Who.** Exactly who may approve that change: the same person, the same app, the same scope `approve`. For an agent's change that is only the `account` page. Both addresses look the change up with the same code, so the two rules cannot drift apart.
- **Never an agent.** An agent's token is not accepted on `/api/`, and the policy of agents has no scope `approve`.
- **Final.** A change leaves `waiting` once, for `running` or for `refused`. When both buttons are pressed at the same moment, one wins and the other gets 410. A refused change answers 410 to approve. There is no undo: the agent can ask again.
- **Too late.** An expired or already approved change answers 410. Refusing does not stop a change that is running. Refusing twice answers the same as once, so a double click shows no error.
- **What the agent is told.** `{"status": "refused"}`, from `GET /agent/pending/<id>` and from `request_status`. No reason, because nobody is asked for one. The tool's text tells the agent not to ask again unless the person tells it to.
- **What `flisk ship` says.** "You refused the deploy. Nothing was deployed." It stops at once.

## Where each part is built

| Repository | Its part |
| --- | --- |
| `flisk-cli` | First. `flisk ship` learns the state `refused`. Today it takes a state it does not know for an approval: it would wait until its 11 minutes are over and then say "You approved it" |
| `connectors` | This record: the address and the new state |
| `account` | Last. A Refuse button next to Approve. Until then nobody can refuse, so the first two parts change nothing that a person sees |

## Options

| Option | Verdict |
| --- | --- |
| **A. A new state `refused` (chosen)** | Agents and the CLI can say the right thing |
| B. `failed` with the reason "the person refused it" | An old `flisk ship` would stop at once, but with "You approved it, but the deploy did not start". And a failure invites an agent to try again |
| C. Only hide it on the page | The agent keeps waiting, and the change could still be approved |
| D. Disconnect the agent on refusal | Too much for one "no". The person can already do that on `account` |

## Consequences

- An agent can still ask for the same change again. The text asks it not to, but nothing prevents it. The daily limit of calls holds, and each request needs its own yes.
- The person's data download shows such a change as `refused`. The database needs no change.
