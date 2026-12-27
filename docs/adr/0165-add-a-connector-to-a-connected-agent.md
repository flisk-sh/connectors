# 0165. A connected agent gets one more connector with one button

Status: Accepted (2026-12-27, by the owner). This is a change to access rights. Adds to [0128](0128-outside-agents-sign-in.md). Part of [0164](0164-work-that-needs-no-computer-of-the-owner.md).

## In short

- Today a person who forgot to tick Ship has to disconnect Flisk in Claude and connect it again.
- Instead, the agent gives them a link. They see "Let Claude also use Ship?", press **Allow**, and the agent goes on.

## Context

A connection keeps the list of connectors that the person ticked. Nothing can change that list. An agent that asks for another connector gets `not_ticked` and has to send the person to the settings of its app. On 2026-12-27 Claude had only `weather` ticked, so a test deploy waited for the owner's Mac, although the `ship` connector was live.

The gateway reads the list from the database on every call, and its four tools are the same for everybody. So a longer list works at once, also in a conversation that is already open.

## Decision

1. **The answer `not_ticked` carries a link**: `https://account.flisk.si/agents/add?agent=<connection id>&connector=ship`. The link gives no right. It only opens a page.
2. **The page** asks the person to sign in if needed. It names the agent, when it was connected and the connector, and says what the consent page says: answers go to the company that runs the agent, and a change waits for a yes. Buttons: **Allow** and **Do not allow**.
3. **Only the person's own connection.** A link to somebody else's connection, an ended one or an unknown connector shows "not found".
4. **Other people's data keeps its own box** ([0134](0134-add-analytics-connector.md)), never ticked in advance. `flisk-ai` ([0157](0157-an-app-gets-its-own-flisk-ai-key.md)) cannot be added here, because it hands out a key.
5. **Allow needs a sign-in from the last 24 hours**, as in rule 3 of [0132](0132-platform-acts-for-a-person.md).
6. **Taking away works too.** The list of agents on `account` gets "Remove" next to each connector. The last one cannot be removed: that is Disconnect.
7. **An agent cannot do any of this.** The gateway gets `POST /api/agents/connectors` with the scope `manage`, and a `GET` for what the page shows, both accepted from `account` only. An agent has no such scope.

## Where each part is built

| Repository | Its part |
| --- | --- |
| `connectors` | First. The new address, and the link in `not_ticked` once the page is live |
| `account` | The page and the Remove buttons |

## Options

| Option | Verdict |
| --- | --- |
| **A. A link to a page of `account` (chosen)** | Works for every agent and on a phone. Nothing is stored for a request |
| B. The step-up of the MCP specification (403 `insufficient_scope`) | [Claude shows a Connect card](https://claude.com/docs/connectors/building/lazy-authentication) for it. But it needs somebody at that conversation, other agents may not know it, and our sign-in makes a new connection each time. It can be added later |
| C. The agent's request waits on `account.flisk.si/waiting` | It would look like a change that runs once. This is a right that stays |
| D. Tick everything at the start | The opposite of 0128 |

## Consequences

- It is easier to give an agent more. A text that the agent reads can make it ask. The page therefore names the connector and what it can do, and nothing is allowed without the press.
- Two connectors on one agent can carry data from one to the other, as 0128 says. The page repeats it when a second one is added.
- The connection id appears in a link. It is not a secret: it opens nothing without the person's sign-in.
