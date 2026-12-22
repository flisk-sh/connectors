# 0136. Download and delete my data, in one place

Status: Proposed (2026-12-22). Uses [0126](0126-who-signs-in-where.md) rule 3 and the token of [0129](0129-service-tokens-are-jwt.md).

## In short

- `account.flisk.si` gets a page, **Your data**. It lists what each Flisk service keeps about you, with **Download** and **Delete**.
- Each service keeps its own data and answers two calls: give this person's data, and delete it.
- **No new connector is needed.** A connector lets a model use a service. Deleting a person's data must be that person's own press.
- One thing comes first: six services know you by GitHub *name*. A name can pass to someone else, who could then download your data.

### Before

![Before: a person has to find the delete button of each service; only platform can delete everything it has about a person, most services have no such button, and only founder has a download](0136-before.svg)

### After

![After: the person presses Download or Delete on account.flisk.si; account asks each service with a signed token for one person and one action; each service checks the GitHub id, stops what runs, and deletes](0136-after.svg)

## Context

Found by reading the code of each service on 2026-12-22:

| Service | Knows a person by | Delete everything | Download |
| --- | --- | --- | --- |
| platform | GitHub id | yes | no |
| ship | name | one project at a time | no |
| fleet | name | keys and providers, one by one | no |
| connectors (the vault) | name | disconnects all, the rows stay | no |
| chat | name | only the AI key | no |
| host | name | no | no |
| analytics | name | no | no |
| inference | to check | no | no |
| grow | GitHub id | one site at a time | no |
| founder | its own user row | one business at a time | yes, one business at a time |
| jobs | GitHub id | no | no |
| voto | its own account row | no | no |

`login`, `account` and `learn` keep nothing about a person on a server.

In the EU a person may ask for a copy of their data and for its deletion, and must get an answer within one month ([GDPR, article 12(3)](https://www.legislation.gov.uk/eur/2016/679/article/12/adopted)). Today a full answer means work by hand in 12 places. This ADR is about how we build it. It is not legal advice.

## Decision

### 1. Two calls, the same in every service

| Call | Scope in the token | Answer |
| --- | --- | --- |
| `GET /person-data` | `person.read` | JSON: the service, the time, and everything it keeps about this person |
| `DELETE /person-data` | `person.delete` | `completed`, or `in_progress` while it stops things; and what stays, why, and until when |

- The status words come from [OpenDSR](https://github.com/opengdpr/OpenDSR), the open standard for such requests. The rest of OpenDSR is for requests between companies, with callbacks and certificates. We do not need it.
- `DELETE` can be sent again without harm. Account asks again until the answer is `completed`, so account still needs no database.
- **A download never holds a secret.** It says that a key exists and when it was added.

### 2. Who may call

Only `account`, with a service token (0129): one person, one service, one action, 60 seconds, `why: person`. It gets its own key pair from flisk-sh/secrets, like every caller.

### 3. The GitHub id decides, not the name

- The token gets one more field, the GitHub id. A service answers only when its stored id is the same.
- Services that know only the name add the id first. A job fills it in once, by asking GitHub which id each name has now.
- A row whose id is not known is never downloaded or deleted this way. It is handled by hand.

### 4. The order inside a delete

1. Stop what runs or costs money: computers, deploys.
2. Take back access given to Flisk at other companies, where they offer a call for it.
3. Take public pages offline.
4. Delete the rows.

If step 1 fails, nothing else is deleted, and the page says so. A computer that nobody can see but that still costs money is worse than a late deletion.

### 5. The page

- Sign-in less than one hour old. The person types their GitHub name to confirm "Delete everything".
- **Download** stands next to **Delete**, and comes first.
- One line for each service: done, still working, or could not. Never "all deleted" when one service did not answer.
- It says what stays. For example: public names on ship are held for 30 days, the history of pages published through git is public, and visit counts hold no name.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. One page, two calls in each service (proposed)** | One place for the person. Services stay separate. A new service joins with two routes | `account` becomes able to delete for anyone. Work in 12 repositories |
| **B. A button in each service** | No new trust between services | The person must find 12 buttons, and never knows if one was missed |
| **C. A connector for privacy, used by a model** | Works from chat. Reuses the approvals | A trick text in a page could make a model ask for it. Too much harm for one careless yes |
| **D. By hand, on request** | Nothing to build. Can start today | Slow, easy to miss a service, and the owner needs access to everyone's data |
| **E. Move all personal data into one store** | One delete | Every service stops when the store stops, and one break-in opens everything |

D is still needed as step 1, until A covers every service.

## Consequences

Good:

- A person can see in one place what Flisk knows about them.
- Knowing people by id also closes the reused-name risk that 0126 left open, in every service that does it.

Bad:

- **Someone who takes over `account` could delete anyone's data.** 0132 keeps "delete" away from the platform for this reason. The limits: `account` is small and gets this one power, its key can be cut off at each service, and a service refuses more than 20 deletes an hour from it and tells the owner.
- Deleted is deleted. There is no undo.
- Copies in Cloudflare's own backups live on until they expire. The page says it.

## Order of work

One pull request for each repository and step.

1. A page in `account` that says how to ask by hand, and a runbook with the table above.
2. The GitHub id in ship, fleet, connectors, chat, host and analytics. Check inference.
3. The shared code for the two calls, here, brought to each service by the sync script.
4. platform and ship answer the calls, and `account` shows them. This is the first useful version.
5. connectors, chat and fleet. Then inference, analytics, host, grow, founder, jobs and voto.
6. A check in GEL: a service that stores people must have the two calls.

## To decide by the owner

1. Option A, with step 1 now?
2. Delete at once (proposed), or wait 7 days with a way back? Waiting protects against a stolen session, but every service then has to remember the request.
