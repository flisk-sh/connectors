# 0154. An agent learns what happened to the change it asked for

Status: Proposed (2026-12-25). Accepted when the pull request that builds it is merged. Adds to [0005](0005-write-and-spend-need-approval.md) and [0131](0131-flisk-cli-signs-in-as-an-outside-app.md).

## In short

- After an agent asks for a change, it may ask one thing: waiting, running, done, failed or expired. For a failure it also gets the reason, in one line.
- It never gets the answer of the call, and it still cannot approve anything.

## Context

A change runs when the person approves it on `account.flisk.si`, and only that page sees the result. The agent is told nothing. `flisk ship` therefore looks at the person's Ship projects until a new deployment appears. When Ship refuses the deploy, for example because no provider is connected, the page says so at once, but the terminal waits 10 minutes.

## Decision

`GET /agent/pending/<id>` with the agent's token answers `{"status": "waiting" | "running" | "done" | "failed" | "expired"}`, and for `failed` also `reason`.

- Only for a change that an agent asked for in the name of the same person, and only when this connection has the change's connector ticked. Anything else is a 404.
- `reason` is the line the person saw, at most 300 characters. It is kept in the new column `pending.error`.
- After a timeout or an error of the service, or when the call never finished, `reason` also says that the change may have happened, so that the agent checks before it asks again.
- Asking does not count towards the daily limit, like `tools/list`: it reads one row and calls no service. Otherwise waiting for one approval would use up the calls for real work.

## Options

| Option | Verdict |
| --- | --- |
| **A. One small address (chosen)** | Answers the question and nothing more |
| B. Also return the answer of the call | The CLI would get the deployment id directly. But every agent would then see the answer of every approved change, and the person approved only the change |
| C. A fourth MCP tool | Claude and other agents could use it too. The gateway has three tools on purpose; it can be added later on top of this |
| D. Nothing | The person waits 10 minutes for a reason that is already known |

## Consequences

- An agent can read why its change failed. That line comes from the service behind the connector and is the same one an agent gets for a read that fails.
- `flisk ship` can say why Ship refused, and knows that the person approved this deploy and not another one.
