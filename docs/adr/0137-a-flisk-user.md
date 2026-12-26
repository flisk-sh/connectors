# 0137. A Flisk user, separate from how they sign in

Status: Accepted (2026-12-22). First of six: 0137 users, [0138](0138-one-session-table.md) sessions, [0139](0139-switch-between-users.md) switching, [0140](0140-login-speaks-openid-connect.md) the protocol, [0141](0141-who-may-do-what.md) access, [0142](0142-session-code-has-one-source.md) shared code and the order of work.

It changes "login stores nothing" in [0001](0001-connectors-is-a-service.md) and [0126](0126-who-signs-in-where.md), and "a person is one GitHub account" in the glossary. [0163](0163-switch-accounts-on-every-site.md) adds passkeys and agent accounts.

## In short

### Before

![Before: login proves a GitHub account and stores nothing; seven services have their own GitHub sign-in code; every site has its own cookie code; the step from name to GitHub id is built five times](0137-before.svg)

### After

![After: a person signs in with GitHub or Google at login; login keeps users, identities, sessions and access in one database; account shows them; every site runs the same session file and stores the user id](0137-after.svg)

- Flisk gets its own **user**, with its own id, such as `usr_7k2m9x...`. GitHub is one way to sign in to it. Google can be the second.
- `login.flisk.si` keeps the users, in one small database. It is the only one that writes there.
- `account.flisk.si` stays a separate repo and is the page where a person sees and changes it.
- Services store the user id next to their data. No service asks GitHub who somebody is.

## Context

Today a Flisk user *is* a GitHub account. Checked in the code on 2026-12-22:

| What | Where |
| --- | --- |
| Data stored under the GitHub **name** | chat, ship, fleet, host, analytics, connectors |
| A table from name to GitHub id, filled by asking GitHub | chat, host, fleet, analytics, and a fifth form in connectors. Five versions of one idea |
| Own GitHub sign-in code | chat (for repository access), host, fleet, analytics, grow, learn, inference |
| A user id that is not a name | founder and grow (`gh_<GitHub id>`), voto (its own account row, with `provider`) |

This has three problems:

1. **Google sign-in has nowhere to go.** A person without GitHub has no name and no id in any table.
2. **A name is not a person.** GitHub lets a freed name be taken by someone else. 0136 repairs this with the GitHub id, service by service.
3. **There is no place to look.** Nobody can answer "which people use Flisk" or "where is this person signed in".

The standard answer is old. OpenID Connect says that the pair of issuer and subject (`iss`, `sub`) is the only thing that names a person, and that a name or an email must not be used for it ([OpenID Connect Core, 5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability)). Google says its `sub` is "unique among all Google Accounts and never reused" ([Google](https://developers.google.com/identity/openid-connect/openid-connect)).

## Decision

### 1. Two tables in login

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,           -- usr_ and 128 random bits. Never reused, says nothing about the person
  name TEXT NOT NULL,            -- shown on pages. Never used to find or allow anything
  state TEXT NOT NULL,           -- active or blocked
  created INTEGER NOT NULL
);
CREATE TABLE identities (
  provider TEXT NOT NULL,        -- github or google
  subject TEXT NOT NULL,         -- the provider's own id: GitHub's number, Google's sub
  user_id TEXT NOT NULL,
  handle TEXT,                   -- the GitHub name now. NULL for Google
  created INTEGER NOT NULL,
  PRIMARY KEY (provider, subject),
  UNIQUE (user_id, provider)     -- at most one GitHub and one Google for each user
);
```

No email and no GitHub or Google token is stored. From Google we ask for `openid profile` only.

### 2. Login writes, account shows

- **login** is the door. It has the database, because it is what proves who somebody is.
- **account** is the page. It asks login, with a service token (0129), and keeps no database.
- Provider keys and connections stay in the vault here. A break-in at login must not open them.

### 3. A second way to sign in is added by hand, never by email

- A signed-in person presses "Add Google" on account, and signs in to Google. That proves both sides.
- Two accounts with the same email are **not** joined. In a study of 75 popular services at least 35 could be attacked by someone who prepared an account for another person's email ([Sudhodanan and Paverd, 2022](https://arxiv.org/abs/2205.10174)).
- An identity that already belongs to another user is refused, with the reason. Joining two users with data is not offered.
- The last way to sign in cannot be removed. Adding or removing one needs a sign-in from the last hour.

### 4. Some sites need GitHub, and say so

Ship deploys from GitHub and pages lives at `@<GitHub name>`. Each site lists what it needs in login's list of sites. A person with only Google who opens such a site is asked to add GitHub. They do not get a broken page.

### 5. How the existing people move

- Nobody has to do anything. At the next sign-in login makes the user from the GitHub id.
- The site gets the user id and the GitHub id together. It writes the user id into the rows that have this GitHub id.
- Rows of people who never come back keep only the GitHub id, and still work for deletion (0136).
- After that the name tables and the code that asks GitHub are **deleted**, in all five services.

### 6. Everything has an end date

| Stored at login | Ends |
| --- | --- |
| Session and device name | 30 days after sign-in. An ended one is deleted 30 days later (0138) |
| Record of changes | 90 days (0141) |
| Access to a closed site | With the user, or after 12 months in which the person did not open that site (proposed) |
| User and identities | When the person deletes the account, or after 24 months without a sign-in |

A user who is deleted for not coming back is deleted in the same way as one who asks for it (0136): every service first, login last. So no service keeps rows under an id that nobody can sign in to. We have no email address, so we cannot warn the person first. The privacy page and the account page say the date.

### 7. A new table cannot be forgotten

login has one list of the tables that hold a user id, and deletes by that list. A test reads the database schema and fails when a table with a user id is not on it. chat does this today with `PERSONAL_TABLES`. Each service gets the same test in the pull request that adds a user id to its tables (0142, step 8).

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Own user id, tables in login (chosen)** | GitHub, Google and later passkeys are equal. One place | login now holds personal data and must be up for a sign-in |
| **B. Keep the GitHub id as the user** | Nothing to build | No Google. Every service must know about GitHub for ever |
| **C. An id made from the first identity**, `gh_123` or `gg_456`, as founder and grow do | No database needed at first | It lies as soon as a person removes GitHub. Someone who comes back with Google first gets a second id, and their old data is lost to them |
| **D. The tables in account** | "Account" sounds like the place | login would ask account on every sign-in, and account asks people to sign in through login: a circle |
| **E. A hosted service** (Auth0, Clerk, WorkOS) | Little code | Personal data of every user at one more company, and a paid plan when we grow |
| **F. A library** ([Better Auth](https://better-auth.com/)) in login | Users, linking, several sessions and teams are ready | A large dependency in the most sensitive place, with its own tables. login is about 500 lines today |

F is the one to look at again when we add passkeys or email. Because sites speak a standard to login (0140), login can change inside without touching them.

## Consequences

Good:

- A new sign-in method is work in one repo.
- Five copies of the name table, and their hourly questions to GitHub, go away.

Bad:

- **login becomes a target.** It knows every user. It holds no email, no provider token and no content, and its sessions are stored as hashes (0138).
- login must answer the two calls of 0136, and is always deleted **last**. A person who comes back later gets a new id.
- Until a service has moved, it has rows with and without a user id.
- A person who loses their only GitHub account loses their Flisk user. The account page suggests a second way to sign in.
- The Thor and GitHub-read connect flows still in login do not belong next to this database. They move here first, as 0001 already asks.

## Decided by the owner

1. One GitHub and one Google for each user (2026-12-22). Someone with a work and a private GitHub has two users, and switches (0139).
2. No email is stored, until there is something to send.
3. A user who has not signed in for 24 months is deleted, without a warning email (2026-12-22).
