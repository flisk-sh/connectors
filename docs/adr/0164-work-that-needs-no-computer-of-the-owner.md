# 0164. Agents work through Flisk's own services, not through the owner's computer

Status: Accepted (2026-12-27, by the owner), with the two P0 parts: 0165, and ship 0052 with `look` of 0169. The other parts stay proposed. Each has its own ADR and can be accepted alone. It uses [0126](0126-who-signs-in-where.md) and [0128](0128-outside-agents-sign-in.md) and changes neither.

## In short

- This week agents waited for hours because the owner's Mac was asleep. The work itself did not need a Mac. It needed the browser there, which is signed in as the owner.
- Agents get calls for that work. The owner says yes on a web page, which a phone can open.
- Nothing here lets an agent approve, read a secret or sign in as the owner.

## Context

What needed the Mac between 2026-12-25 and 2026-12-27:

| Step | Why the Mac | What replaces it |
| --- | --- | --- |
| Deploying a test page on Ship | The owner's Chrome is signed in. The `ship` connector can deploy, but this agent was not allowed to use it | [0165](0165-add-a-connector-to-a-connected-agent.md) |
| The owner's yes | It is a web page, so a phone should do, but the request ends after 10 minutes | [0166](0166-a-deploy-request-waits-a-day.md) |
| Making a GitHub App and saving its key | A script with `gh`, and a page on `127.0.0.1` | [0167](0167-make-a-github-app-from-a-phone.md) |
| Seeing the owner's projects on Platform | The page needs the owner's session | [0168](0168-add-a-platform-connector.md) |
| Looking at earlier deploys, stopping an app | Only on Ship's page | [0169](0169-more-ship-actions-for-agents.md), ship 0053 |
| Seeing if the deployed page opens | The network of a cloud agent may refuse `*.app.flisk.si` | [0169](0169-more-ship-actions-for-agents.md), ship 0052 |
| Entering an app's secrets | The agent could not even say which are missing | [0169](0169-more-ship-actions-for-agents.md), ship 0054 |
| Trying a deploy after a release of Ship | Nothing but a person could start one | ship 0055 |

The ship ADRs are in [flisk-sh/ship](https://github.com/flisk-sh/ship/tree/main/docs/adr).

## Decision

1. **A step that agents repeat gets a call in its service**, with a connector here ([0119](0119-every-flisk-service-has-a-connector.md)). Driving the owner's browser is the last choice, not the first.
2. **What only the owner may do gets a page that works on a phone**: a yes, a secret, a sign-in, a press at GitHub.
3. **The rules stay.** A read runs at once. A change waits for a yes ([0005](0005-write-and-spend-need-approval.md)). An agent never gets the scope `approve`.
4. **These stay on the services' own pages**: values of secrets, provider keys, deleting a project, short names.

## What still needs a person

- GitHub's own confirmation ("Confirm access"). It [accepts](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/sudo-mode) a passkey or GitHub Mobile, so a phone is enough. We found no API that replaces it.
- A program that exists only for a Mac. [0148](0148-hands-on-a-computer.md) is about that.

## Order

Scored 1 to 10 for impact, confidence and ease. The scores are our judgement, not a measurement.

| Priority | Decision | I | C | E | Score |
| --- | --- | --- | --- | --- | --- |
| P0 | 0165: add a connector with one button | 9 | 9 | 7 | 567 |
| P0 | ship 0052, with its part of 0169: what the address answers | 8 | 9 | 7 | 504 |
| P1 | 0166: a deploy request waits a day | 7 | 8 | 7 | 392 |
| P1 | ship 0053, with its part of 0169: earlier deploys and stop | 6 | 9 | 7 | 378 |
| P1 | ship 0054, with its part of 0169: missing secrets by name | 7 | 7 | 6 | 294 |
| P1 | ship 0055: a test deploy after each release | 7 | 7 | 5 | 245 |
| P2 | 0168: the platform connector | 5 | 8 | 6 | 240 |
| P2 | 0167: a GitHub App from a phone | 6 | 7 | 4 | 168 |

0167 is last because an App is made rarely, and it needs the most care.

## Options

- **A. Calls in the services, a yes on a page (chosen).**
- **B. Keep a computer awake for the agents.** No code. But every agent then acts with all the rights of the owner's browser, and work stops with that one computer.
- **C. A browser in the cloud, signed in as the owner.** The same rights, in one more place, and GitHub would still ask for its confirmation.
- **D. One long-lived API key for agents.** Easy to use, but it skips the yes, and a leak is everything. 0126 decided against it.

## Consequences

- An agent without the Mac can deploy, look, report and stop. It still waits for the owner's yes to each change.
- Each new call is one more thing a stolen key could do. Each ADR says what.
- An agent spends its daily limit of calls (500) on more kinds of work.
