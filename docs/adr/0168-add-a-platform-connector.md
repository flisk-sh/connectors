# 0168. Add a platform connector

Status: Proposed (2026-12-27). Follows [0119](0119-every-flisk-service-has-a-connector.md). Part of [0164](0164-work-that-needs-no-computer-of-the-owner.md).

## In short

- Platform knows a person's projects: name, website and repository. Only its own page and two Flisk services can read that list.
- A `platform` connector lets an agent read it, check a project's website, and ask to add a project.
- It does not deploy. The `ship` connector does.

## Context

An agent that is told "deploy my shop" does not know which repository that is. It asks, or it looks in the owner's browser. Platform has the answer.

Platform already has signed calls for other services ([its ADR 0010](https://github.com/flisk-sh/platform/blob/main/docs/adr/0010-edit-and-share-projects.md)): `project_list` and `project_add`, for Ship and Analytics. It also has a live check of a website, open to everybody ([its ADR 0003](https://github.com/flisk-sh/platform/blob/main/docs/adr/0003-live-checks.md)).

## Decision

`connectors/platform.json` with three actions:

| Action | Effect | What it does |
| --- | --- | --- |
| `projects` | read | The person's projects: id, name, website, repository, links |
| `check` | read | Runs Platform's live check for **one of these projects**: does the site answer, how fast, and what is missing |
| `add_project` | write | Adds a website or a repository to the list, after the person's yes |

- **The calls** use the service JWT ([0129](0129-service-tokens-are-jwt.md)), caller `connectors`, `why: approved`, with the person's GitHub id. Platform adds the caller with `project_list` and `project_add`. It accepts only `person` as a reason today, so its list has to allow `approved` for this caller.
- **`check` takes a project id, not an address.** The gateway looks the address up in the person's list. An agent that may name any address could send data out with it.
- **What comes back is data.** Names, links and page titles are written by people. The gateway marks them as untrusted.
- **Left out:** editing and deleting a project, keys, visitors, computers and practice. Visitors have their own connector ([0134](0134-add-analytics-connector.md)).

## Options

- **A. A small connector next to `ship` (chosen).** Each service answers for its own things.
- **B. One connector for everything: Platform passes calls on to Ship, Inference, Analytics and Fleet.** One tick for the person. But that tick would cover five services, and Platform acts on a press of a button ([0132](0132-platform-acts-for-a-person.md)), not for a model.
- **C. An API key made on Platform's page.** One more kind of key to store, limit and revoke.

## Consequences

- If the gateway's key leaks, somebody could read anybody's list of projects and add to it, until the key is replaced. They could not edit or delete.
- Order: flisk-sh/secrets gives Platform the public key of `connectors`. Then Platform adds the caller. Then the connector file is merged here.
- `add_project` changes only a list, but it is a write and waits for a yes like every other.
