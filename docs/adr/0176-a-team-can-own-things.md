# 0176. A team can own things, and Login says who is in it

Status: Proposed (2026-12-29). It builds part 3 of [0141](0141-who-may-do-what.md) ("Teams, later") and needs [0137](0137-a-flisk-user.md). It moves teams ahead of the order in [0145](0145-what-is-built-next-for-users-and-their-data.md).

## In short

- **Team** is the one word for organization, company and tenant. The words and the banned ones are in the [shared glossary](https://github.com/flisk-sh/.github/blob/main/docs/GLOSSARY.md).
- A thing has one owner: a user or a team.
- Login keeps teams and members. Account shows and changes them. Each service still decides about its own things.
- The first team is Flisk, and Analytics is the first service that uses it.

```
 odykyi (admin)      kburym (member)
        |                  |
        v                  v
 +--------------------------------+
 | LOGIN                          |     ACCOUNT
 |  User            [live]        |<--- Team page [new]
 |  Team "Flisk"    [new]         |     invite, accept,
 |  Members, roles  [new]         |     change role, remove
 +--------------------------------+
        ^
        | "which teams is this person in?"
        | asked again after 15 minutes at most
        |
 1. Analytics            [new]
 2. Traces, Inference    [later]
 3. Platform, others     [later]
```

## Context

0141 put teams off on 2026-12-22, because nothing in Flisk could be shared. 0145 says that access is worth building "when a second person needs in". That has happened: kburym works on Flisk's sites and cannot see their numbers.

Read in the code on 2026-12-29:

| What | Today |
| --- | --- |
| Analytics | `sites.owner` is one GitHub name. Every route compares it with the person who asks. `ALLOWED_LOGINS` is one name, odykyi |
| Login | Users and identities are live (0144). There is no access table and no team |
| The sign-in token | GitHub name and number. No user id and no teams |
| Ending a session from one place (0138) | Not built |

The access table of 0141 would not be enough. It says who may open Analytics, and Analytics is open to everyone already. It does not say whose sites a person sees.

## Words

| Word | For | Banned for this |
| --- | --- | --- |
| **Team** | People who share Flisk sites and projects | org, organization, company, tenant, workspace, group |
| **Team page** | The page on Account to invite and remove people | org page, tenant page, company page |
| **Member** | Someone in a team | teammate, seat, collaborator |
| **Admin** | A member who can invite and remove people | owner, manager |
| **User** | One person with a Flisk login | customer, profile |
| **`team_`** | How a team's id starts | `org_`, `tenant_` |

"Owner" keeps one meaning: the user or team that a thing belongs to. It is never a role. A GitHub organization keeps its name.

## Decision

### 1. Three tables at Login

```sql
CREATE TABLE teams (
  id TEXT PRIMARY KEY,           -- team_ and 128 random bits. Never reused
  name TEXT NOT NULL,            -- shown on pages. Never used to find or allow anything
  created INTEGER NOT NULL
);
CREATE TABLE team_members (
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,            -- member or admin
  added_by TEXT NOT NULL,        -- a user id
  created INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE TABLE team_invites (
  team_id TEXT NOT NULL,
  provider TEXT NOT NULL,        -- github
  subject TEXT NOT NULL,         -- GitHub's number, looked up when the admin types the name
  role TEXT NOT NULL,
  invited_by TEXT NOT NULL,      -- a user id
  expires INTEGER NOT NULL,      -- 14 days
  PRIMARY KEY (team_id, provider, subject)
);
```

- An invitation is for the GitHub number and not the name, because a name can pass to someone else. The person accepts on account.flisk.si, so nobody is put in a team without a yes.
- Tables that hold a user id go on the deletion list of 0137, part 7. An invitation holds a GitHub number, so a deletion must find it too.
- Invitations, role changes and removals are in the record of changes (0141, part 4).

### 2. Two roles

| Action | Member | Admin |
| --- | --- | --- |
| See the team's things, such as sites, numbers and click maps | Yes | Yes |
| Add, change or remove a thing, or make a key for it | No | Yes |
| Invite and remove people, change roles | No | Yes |

A team always has an admin. The last one names another before leaving or deleting their account.

### 3. How a service knows

- A service asks Login with a signed service call (0129) for the teams and roles of one person, found by the GitHub number in `sub_id`.
- It keeps the answer for 15 minutes at most. An action that changes something for a team always asks again.
- When Login does not answer, the last answer is good for one hour for reading. Changes are refused. These are the times of 0138.
- The teams are not put in the sign-in token. A site keeps its own session for days, so a removed member would keep access until it ended.
- Only services on Login's caller list can ask. Sites of outside companies cannot.

When 0138 is built, the teams come with its session check, and this call goes away.

### 4. How a service stores it

The team id goes in the owner column that the service has. A GitHub name cannot contain `_`, so `team_...` can never be somebody's name, also in services that still store names. The `may(user, action, thing)` function of 0141 gets the person's teams, and every route asks it.

A person's own things stay their own. Moving a thing to a team is a press by its owner, who must be an admin of that team.

### 5. One team first

Flisk makes the first team by hand: odykyi as admin and kburym as member. Making teams is not open to everyone yet. That needs an answer to who pays, what the limits are, and what happens to the things of a deleted team.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Teams at Login, things in the service (proposed)** | One list of members for every site. Fits the owner column | Login gets a new call that services depend on |
| **B. Add kburym to a list in Analytics** | Smallest change | One more list of names in settings, which 0141 wants to remove. Again for each next person and site |
| **C. Read the members of the GitHub organization** | No list of our own | Needs access to the organization at GitHub. Not everyone there should see everything. No use for people without GitHub |
| **D. Share each thing with each person** | Exact | Dozens of sites times every person, in every service |
| **E. Share the odykyi account** | Nothing to build | Nobody can tell who did what, and one person cannot be removed alone |

## Order of work

Each step is one pull request for each repo.

| Step | Repo | What |
| --- | --- | --- |
| 1 | login | The tables, the call for services, deletion, and the first team |
| 2 | account | The Team page: members, invite, accept, change role, remove |
| 3 | analytics | `may()` in every route, team owners, and the Flisk sites moved to the team |
| 4 | traces, inference | The team replaces their lists of names |
| 5 | platform, then others | A project can belong to a team |

kburym sees the Flisk sites after step 3. If that is too late, option B can come first as read-only access, and step 3 removes it.

## Consequences

- A removed member can read for up to 15 minutes more, or up to an hour when Login is down. They cannot change anything.
- Login learns who works with whom. Its `PRIVACY.md` changes in the pull request of step 1.
- An admin of the Flisk team can change every Flisk site in Analytics, so there should be few.
- Visits by team members to the team's sites must be left out of the numbers, as the owner's are today.
- Flisk's own sites have no personal limits in Analytics because their owner is on `ALLOWED_LOGINS`. Step 3 must keep that for the Flisk team.

## For the owner to decide

1. Teams now, and not after sessions and Google?
2. Is kburym a member, as proposed, or an admin?
3. May the Flisk sites in Analytics move from odykyi to the Flisk team?
