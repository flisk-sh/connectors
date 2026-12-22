# 0132. platform.flisk.si may act for a person, in a short list of actions

Status: Proposed (2026-12-22). Uses [0126](0126-who-signs-in-where.md) rule 3 and the token of [0129](0129-service-tokens-are-jwt.md). Nothing is built until the owner accepts this.

## In short

- [platform.flisk.si](https://github.com/flisk-sh/console) is the console over all Flisk services. Today its buttons open the service's own page.
- We want the button to do the step: press Deploy, and the app deploys.
- For that, five services must believe the console when it says "Ana pressed this". This page lists **exactly** what they believe it about, and nothing else is allowed.

## Decision

The console signs a 60-second service token (0129) for one person, one service and one action. A service accepts it only for the actions in this table.

| Service | May read | May do, after the person presses the button | Never |
| --- | --- | --- | --- |
| ship | their projects and deploys, names of settings | create a project, deploy, stop | read the value of a secret, delete a project |
| analytics | their sites and visitor numbers | add a site | read another person's site, delete a site |
| inference | their usage, names of their keys | make a key, revoke a key | read a key again after it was made |
| fleet | their providers and running computers | stop a computer | start one, read or add a provider key |
| traces | errors of their own apps | nothing | read Flisk's own errors |

Rules for all five:

1. **A press is the yes.** The console sends a "do" action only from a button the person pressed in that moment. No timer, no script and no model may start one. When a model wants to act, it goes through the gateway and its approvals (0126 rule 2).
2. **Anything that costs money or makes something public asks once more**, and names what will happen. Deploy is both.
3. **The sign-in is fresh.** For a "do" action the person signed in less than 24 hours ago. A GitHub name can change owner, and an old session must not act for the new one.
4. **The service decides who owns what.** The token says who is asking. The service still checks that this project or site belongs to them.
5. **A new key is shown once** and is not stored or logged by the console.
6. **The console has its own key pair**, made and replaced by flisk-sh/secrets, like every other caller. Removing its public key from a service cuts it off there at once.

## What can go wrong

| If this happens | The damage is |
| --- | --- |
| Someone takes over the console's server | They can do the actions in the table as any person, until its key is removed. They cannot read secrets or delete anything |
| A page tricks a signed-in person's browser | Nothing: a "do" request must come from the console's own page |
| A token leaks | One action, one service, one person, 60 seconds |

The first row is the real cost of this decision. It is why the "Never" column exists.

## Options

- **A. Signed calls with a fixed list (recommended).** Real one-click, and the damage has a limit.
- **B. Keep links.** No new trust. Every action takes a second page, and the console cannot show your apps or your visitors. This is what is live now, and it stays if the answer is no.
- **C. The person pastes an API key of each service into the console.** Rejected: the console would hold many long-lived keys, the thing 0127 removed.
- **D. Everything through the gateway, with an approval each time.** Safe, but the person who just pressed Deploy would have to approve it again. Right for models, wrong for a button.

## Order of work

Each step is its own pull request and useful alone.

1. Key pair for the console.
2. ship: list and deploy.
3. analytics: numbers on the project page. Analytics is invite only today; opening it to everyone is a separate decision.
4. inference: make and revoke a key.
5. fleet: list and stop.
6. traces: it needs keys for each owner first, which it does not have.

## For the owner to decide

1. Accept option A with this list?
2. If only a part: steps 1 and 2 already give one-click deploy.
