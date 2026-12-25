# 0155. A tool that says what happened to a request

Status: Proposed (2026-12-25). Accepted when the pull request that builds it is merged. Changes [0003](0003-small-gateway-surface.md) (three tools become four) and takes option C of [0154](0154-an-agent-learns-what-happened-to-its-change.md).

## Context

0154 lets an agent ask what happened to its change at a web address. The Flisk CLI can use that. Claude and other MCP agents cannot: they have only the gateway's tools. In a rehearsal of a deploy with Ship, Claude could not tell a refused deploy from one that nobody had approved yet.

## Decision

A fourth MCP tool, `request_status`, takes the pending id and gives the same answer as `GET /agent/pending/<id>`: waiting, running, done, expired, or failed with the reason.

- The limits are those of 0154: only changes that an agent asked for in the name of the same person, and only of connectors this connection has ticked. Never the answer of the call. It cannot approve.
- It does not count towards the daily limit and is not in the list of calls that `account` shows, like the address.
- It is for outside agents. An app of ours approves its own changes and already gets the answer.

## Options

- **A. A fourth tool (chosen).** Every MCP agent finds it by itself.
- **B. An action of each connector.** The same thing many times, and new connectors would forget it.
- **C. Nothing.** The agent asks the person, who saw the reason on another page.

## Consequences

- An agent can read the state and the failure reason of any change that this person's agents asked for with a connector it has ticked, if it knows the id. Ids are long and random, and only the agent that asked gets one.
- Every app and agent loads one more tool description.
