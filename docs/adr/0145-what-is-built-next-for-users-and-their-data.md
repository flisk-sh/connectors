# 0145. What is built next: the rest of download and delete, then sessions

Status: **Proposed (2026-12-23). The owner has not decided. Nothing here is built.**

It adds to [0136](0136-download-and-delete-my-data.md) and [0137](0137-a-flisk-user.md) to [0144](0144-login-keeps-users-in-a-durable-object.md). It does not repeat them. It changes one thing in them: the order in [0142](0142-session-code-has-one-source.md).

## In short

![The order: first download and delete in nine more services, then sessions with sign out everywhere, then the user id in every service, then Google and switching, and the access table last](0145-order.svg)

- **First, finish download and delete.** Nine services still keep data about a person that they cannot give or delete by themselves. A person can ask for it today, and the law gives one month.
- **Then sessions**, and "Sign out everywhere" with them.
- **Then** the user id in every service, then Google, with user switching.
- **The access table comes last.** Today it would replace two lists with one name in each.
- One new choice: a site asks "is this session still open?" in the standard way (RFC 7662), not in a format of our own.

## Where we are

Read in the code on 2026-12-23.

| Order in 0142 | State |
| --- | --- |
| 1, 2. One shared `flisk-session.js` | Done in the sites, except inference, which has its own code |
| 3. Thor and GitHub-read leave login | Done: login has no connect flow |
| 4. login's database | **Users and identities are live** (0144). No sessions, no OpenID Connect |
| 5. to 7. Sign out everywhere, switching, access table | Not built |
| 8. Services store the user id | Not built. The sign-in token carries no user id |
| 9. Google | Not built |

Download and delete works for Platform, Ship, Connectors, Chat, Fleet, and Login.

One promise is not built either. login's privacy page says that a user is deleted after 24 months without a sign-in (0137, part 6). No code does this. The first one is due in December 2028. It is built with sessions, which add the same kind of clean-up.

## Part 1. Who still needs download and delete

| Service | Keeps about a person | Found by | Before the rows are deleted | In the way |
| --- | --- | --- | --- | --- |
| host | their keys at hosting companies, their computers | name, with a table of GitHub ids | **stop the computers** with their key, which costs them money | a computer that cannot be stopped |
| inference | Flisk keys, their own AI key, use counts | GitHub id (`users.id`) | end the keys | shares one database with host, voto and fleet |
| analytics | their sites, keys and visit counts | name, with a table of GitHub ids | nothing | rows with no id stay by hand. Old visit events cannot be deleted one by one, and end after 3 months |
| voto | account with name, picture and **email**, listings, votes | GitHub id (`provider_user_id`) | take listings down | what stays after a ban. The shared database |
| founder | businesses, published pages, **emails of their visitors** | GitHub id (`gh_<id>`) | take pages offline | no delete of the whole user |
| learn | exam results and questions seen | GitHub id | nothing | nothing. It has its own delete |
| business | their sites and plans | GitHub id | nothing | nothing. It has its own delete |
| jobs | jobs, agent keys, a record of events | GitHub id | cancel open jobs, end agent keys | what stays in the record |
| grow | sites, leads, listings | GitHub id | take listings down | leads are about other people |

**learn and business are new in this list.** 0136 says learn keeps nothing, and business is newer than 0136. `account.flisk.si/your-data` names neither of them today. The first pull request adds them to its list of services.

Not on the list: maps and bot have no sign-in. Their rows are not tied to a GitHub account.

Order: **host and inference first** (they hold other companies' keys), then analytics, voto and founder (other people's or private data), then learn, business, jobs and grow. analytics is the smallest step, because it already accepts service calls. One pull request for each service, then one in account and one for the watch in GEL. The check of 0136 step 6 (a service that stores people must have the two calls) is built after the last one.

This does not wait for sessions or user ids.

## Part 2. Sessions and "Sign out everywhere"

The design is in 0138 and 0140. Two things are missing before it can be built.

**1. Measure first.** 0138 asks to measure whether a call through a service binding counts in the free 100,000 requests a day. With 0144, each check is also one request to login's Durable Object, which has its own free 100,000 a day. Both numbers go into ADR 0019 in flisk-sh/gel before the second site moves.

**2. The form of the question "is this session still open?"** 0138 says that a site asks login. It does not say how. [RFC 7662, Token Introspection](https://www.rfc-editor.org/rfc/rfc7662), is the standard for this:

- At `/token` (0140) OpenID Connect already returns an access token. login makes it a random value that points to the row in `site_sessions`, and keeps only its hash.
- The site sends it to `/introspect` and gets `{"active": true, "sub": …, "sid": …, "auth_time": …, "roles": …}`, or `{"active": false}`.

So there is no format of our own, and ready libraries know it.

Build OpenID Connect and sessions together, in login and `flisk-session.js`. A site's cookie then changes once, and people sign in again once, not twice. "Sign out everywhere" on account follows as soon as two sites use it.

Not now: [Back-Channel Logout](https://openid.net/specs/openid-connect-backchannel-1_0.html) (every site would need a table of sessions, see 0138) and [CAEP session-revoked](https://openid.net/specs/openid-caep-1_0.html) (made for events between companies).

## Part 3. User id, Google, switching, access

| Step | Why here |
| --- | --- |
| User id in services, host and fleet first, then the vault | A person who signs in with Google has no GitHub id. Without this they have no rows anywhere |
| Google, starting with a site that does not need GitHub | 0137. `provider_user_id` in voto and the schema of login already allow it |
| User switching (0139), with Google | Until then GitHub's own picker does the job. With two providers it does not |
| Access table (0141) | Only analytics and traces are closed by a list, and each list is one name. It is worth building when a second person needs in |

When the access table is built, look at [OpenID AuthZEN](https://openid.net/specs/authorization-api-1_0.html) for the form of "may this user do this?". We do not need it for one role sent with the session.

## Options for the order

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Download and delete first (proposed)** | Closes a legal duty that is manual today. Each step is small and works alone | "Sign out everywhere" comes later. A stolen site cookie cannot be ended until then |
| **B. Sessions first** | A stolen cookie can be ended sooner | Changes every site's sign-in while nine services still need work by hand |
| **C. The order of 0142 as it is** | Already decided | Builds switching and the access table, which help nobody yet, before the user id that Google needs |
| **D. Both at once, by different agents** | Fastest on paper | Both change the same services. 0142 records what parallel copies cost |

## Consequences

- account can delete from more services, so a break-in at account does more harm. The limits of 0136 stay: its own key, 20 deletions an hour, and the watch in GEL.
- host, inference, voto and fleet share one database. A mistake in a delete there can reach a neighbour's table, so each service deletes only its own tables and has a test for that.
- Until sessions are built, the only way to end a stolen cookie is still to change a site's secret.

## The owner decides

1. **The order:** A (proposed), B, C or D.
2. **RFC 7662** for the session check: yes (proposed), or our own small answer.
3. **The access table last**, until a second person needs a closed site: yes (proposed), or keep its place in 0142.
4. **learn and business** join download and delete: yes (proposed). Each already has a delete button, so the other choice is to only name them on the page.
