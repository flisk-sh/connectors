# 0162. A deploy names the app's folder

Status: Accepted (2026-12-26). It goes live only with the owner's yes. Adds to [0130](0130-add-ship-connector.md) and [0158](0158-a-deploy-that-cannot-work-is-not-asked-for.md). Ship's side is its ADR 0049.

## In short

- `deploy` takes an optional `folder`, such as `apps/web`, for a repository with several apps.
- The approval line names it, so the person says yes to that folder and no other.

## Context

Ship can deploy a chosen folder of a repository, but only its own page could choose it. An agent whose repository holds several apps got an error and had to send the person to that page.

## Decision

- The gateway checks the folder by Ship's rule: plain names, no `..`. Ship checks it again, because it goes into shell commands.
- The approval line reads "Put the folder apps/web of octo/shop online at a public address".
- Ship keeps the folder for later deploys of the project.
- When a deploy finds several apps, `next` lists their folders and tells the agent to ask the person which one. Only plain folder names are passed on, since they come from the repository.
- No new action for the gateway: the folder travels with the deploy it may already ask for.

## Options

- **A. An argument of `deploy` (chosen).** One approval for one deploy.
- **B. An action of its own.** Two approvals, and a change to what the gateway may do at Ship.

## Consequences

- Ship goes live first: an older one ignores the folder and looks for the app itself.
- `flisk ship` can offer the same with a `--folder` option. That is flisk-cli's change.
