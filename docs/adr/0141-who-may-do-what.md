# 0141. Who may open a site is decided at login, who may touch a thing is decided by its service

Status: Accepted (2026-12-22). Needs [0137](0137-a-flisk-user.md) and [0138](0138-one-session-table.md).

## In short

- Signing in says **who** you are. This ADR is about **what you may do**.
- One small table at login says who may open which site, and as what. It replaces the lists of names in settings files.
- "Is this my project?" stays in the service that has the project.
- Teams are prepared for, and not built.

## Context

Today "may this person do this?" is answered in four ways:

| Question | Answered by | Problem |
| --- | --- | --- |
| May they open the site? | A list of GitHub **names** in a setting: `ALLOWED_LOGINS` (analytics, inference), `ADMIN_LOGINS` (traces), `AI_LOGIN_OWNERS` (inference) | A name can pass to someone else. A change is a deploy. No one sees all lists together |
| Is this thing theirs? | Each service compares the owner in the row with the session | By name in six services |
| May this program call? | The caller list in each service (0126, 0129) | None |
| What may this agent do? | The gateway, with approvals (0005, 0128) | None |

The last two work and stay. The first two change.

## Decision

### 1. Access to a site: one table at login

```sql
CREATE TABLE access (
  user_id TEXT NOT NULL,
  site TEXT NOT NULL,            -- traces.flisk.si
  role TEXT NOT NULL,            -- member or admin
  given_by TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (user_id, site)
);
```

- A site is **open** (everybody may sign in: chat, ship, platform) or **by invitation** (analytics, traces). This is one word in login's list of sites. The default is by invitation, so a forgotten word closes a site and does not open it.
- The role comes with the sign-in and again with the check every 15 minutes. Taking access away therefore works like ending a session.
- Only an admin of login itself changes the table, on a page in account. The first admin is set in login's settings by GitHub id.
- Two roles. A third one needs a site that really has three kinds of people.

### 2. Access to a thing: in its service

Every service gets one function, `may(user, action, thing)`, and every route asks it. Rows have an `owner` column with the user id. No other service is asked.

### 3. Teams, later

A user id starts with `usr_`. A team id would start with `team_`, and fit in the same `owner` column. So teams can come without changing every table. What a team is, who invites and who pays is its own ADR. [0176](0176-a-team-can-own-things.md) proposes it.

### 4. A record of changes

login writes one row for each sign-in, added or removed way to sign in, ended session, and given or removed access. A person sees their own on account. Kept for 90 days.

### 5. "Who has access to what", on one page

| Question | Source |
| --- | --- |
| Where am I signed in? | `site_sessions` (0138) |
| Which agents act for me? | connectors (0128) |
| Which services are connected? | the vault here |
| Who may open a closed site? (admins) | `access` |

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Sites at login, things in the service (chosen)** | One small table. No call to login for each thing | Two places, with a clear line between them |
| **B. Everything in one permission service**, as in Google's Zanzibar | One answer for all. Good for deep sharing | Every read asks it. Airbnb's version [took more than two years](https://medium.com/airbnb-engineering/himeji-a-scalable-centralized-system-for-authorization-at-airbnb-341664924574). We have no sharing yet |
| **C. As today** | Nothing to do | Names in settings, and no overview |

B becomes right when many services share things between many people. The `may` function is the one place that would change.

## Consequences

- An admin of login can open every closed site. There should be few, and each change is in the record.
- A person who loses access keeps their data until it is deleted.
- The lists in settings go away, one site at a time.

## Decided by the owner

1. Teams come later (2026-12-22). Nothing in Flisk can be shared today, so nothing would use them.
