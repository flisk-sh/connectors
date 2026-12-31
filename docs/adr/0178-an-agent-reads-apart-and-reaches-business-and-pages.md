# 0178. An agent reads apart, stops an app, and reaches Business and Pages

Status: Accepted (2026-12-31, by Kate, with [platform ADR 0031](https://github.com/flisk-sh/platform/blob/main/docs/adr/0031-one-main-way-in-for-each-service.md))

## In short

- A fifth MCP tool, `read`, runs only actions that read.
- `ship` gets `stop`, after the person's yes.
- Two new connectors, `business` and `pages`, only read.

## Decision

1. **`read` beside `call`.** It takes the same input and refuses an action whose access is `write` or `spend`, before anything waits or runs. An app can then allow reads without asking each time. `call` still runs reads, so nothing that works today changes.
2. **`stop` takes a repository, not an id**, so the line the person approves names what stops. Two projects of one repository need the folder. Ship allows it in [its ADR 0060](https://github.com/flisk-sh/ship/blob/main/docs/adr/0060-an-agent-may-stop-an-app.md).
3. **`business` and `pages`** call the MCP servers of those products over service bindings, with no key and no grant.
4. **Pages publishing is left out.** `publish_page` answers with a key that is shown once, and a change that waits for a yes does not return its answer to the agent. The Pages MCP server itself publishes.

## Options

ICE is impact, confidence and ease, each from 1 to 10, multiplied. The scores are our judgement, and nobody has used these yet.

| Option | Impact | Confidence | Ease | ICE | Why |
| --- | --- | --- | --- | --- | --- |
| **A. A `read` tool beside `call`** | 6 | 6 | 9 | 324 | Old clients keep working |
| B. `call` refuses reads | 4 | 5 | 8 | 160 | Breaks every client |
| C. A tool for each action | 4 | 4 | 3 | 48 | Many tools fill an agent's memory |

## Consequences

- An agent has to be ticked for `business` or `pages`, as for any connector.
- Grow limits plans for one visitor and for everybody. Calls from the gateway count as one visitor, so agents share that visitor's plans.
- A `customer_plan` can take two minutes. An app that waits less gets no answer, and the same site asked again that day gives the same plan.
