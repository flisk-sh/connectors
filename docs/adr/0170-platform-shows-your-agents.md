# 0170. Platform shows the agents you connected, and changes nothing

Status: Accepted (2026-12-27, by the owner, on a card: "Yes, read only"). Adds a service to the table of [0132](0132-platform-acts-for-a-person.md). Platform's side is its ADR 0021.

## In short

- Platform gets a screen for MCP. On it a person sees the agents they signed in here, what each may use, its last calls, and the changes that wait for a yes.
- Platform may **read** that, with a signed token for one person, for 60 seconds. It can change nothing.
- Approving, refusing, adding a connector and disconnecting stay on account.flisk.si.

## Context

The owner asked for a cabinet for MCP: one place with your servers and your agents. The facts about agents are in this vault, and only Flisk Account could read them, with the shared secret `fa1` that also lets it disconnect and approve.

## Decision

| Service | May read | May do | Never |
| --- | --- | --- | --- |
| connectors | names of the person's agents, their connectors, when and which action they called, the one-line summary of each waiting change | nothing | approve, refuse, add or take away a connector, disconnect, read arguments, answers, grants or tokens |

- One route, `GET /service/agents`, one action, `agent_list`, one reason, `person`. The caller list is `worker/src/service-callers.js`.
- The person is found by their GitHub id. A token without one is refused, because a name can pass to somebody else.
- The answer has no ids of agents or changes. They are only of use for a change.
- The key is platform's own, made and replaced by flisk-sh/secrets like for its other services.

## Options

Scored 1 to 10 for impact, confidence and ease. The scores are our judgement.

| Option | I | C | E | Score | Why |
| --- | --- | --- | --- | --- | --- |
| **A. Read only, signed token (chosen)** | 7 | 9 | 7 | 441 | One place to look, and a break-in at Platform changes nothing |
| B. Also disconnect from Platform | 8 | 6 | 6 | 288 | One page less, but a break-in could end anybody's agents |
| C. Only links to Flisk Account | 3 | 10 | 9 | 270 | No new access, and no cabinet either |

## Consequences

- Whoever takes over Platform can read whose agents did what in the last 30 days, until its key is removed. Before, they could not.
- The order: this route, then the key, then the screen. Without the key the route refuses everybody, and the screen says that it is not connected yet.
