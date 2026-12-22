# 0142. Session code has one source, and the order of work

Status: Accepted (2026-12-22). Uses ADR 0014 of [flisk-sh/gel](https://github.com/flisk-sh/gel/blob/main/docs/adr/0014-shared-files-have-one-source-in-gel.md). Contains the order of work for [0137](0137-a-flisk-user.md) to 0141.

## In short

- One file, `flisk-session.js`, does everything a site needs for sign-in. Every site gets the same file, and a check fails when somebody changes a copy.
- The five versions of the "name to GitHub id" code are not shared. They are deleted, because login knows it (0137).
- This file comes **first**, before the database. After it, each later step is a change in login and one file.

## Context: why there are so many copies

Counted on 2026-12-22:

| Code | Versions |
| --- | --- |
| Make and read the session cookie | 14 services, each with its own |
| Check login's token | 10 services: 5 have the same text (chat, founder, grow, learn, ship), 5 their own (account, jobs, platform, traces, voto) |
| Sign in with GitHub directly | 7: analytics, chat, fleet, grow, host, inference, learn |
| Name to GitHub id | 5: analytics, chat, connectors, fleet, host |

`host` and `fleet` show it best. Their session and people files are the same code, apart from the names of the cookie and tables, and small differences that came later.

How it happened:

1. Each service began by copying the nearest one. Nothing else was on offer.
2. 0136 asked for the GitHub id in six services. The work was given to several agents at the same time, one for each repo. Each wrote it again. Nobody was asked to write it once.
3. 0133 already said that old sign-in code is "one more reason to move them, not a reason to copy it into them". No check stopped it.

It has cost us already. The copy in chat asked its database a question that is too large for Cloudflare's D1. It would have stored no id for anybody. The copies in host and fleet did not have this mistake, and the tests in chat did not see it.

## Decision

### 1. One file

`flisk-session.js` contains: start a sign-in, finish it, read the session, ask login when it is time, ask for a fresh sign-in, switch, sign out, and refuse a change that comes from another site. The best version we have is the portal kit, so that is the start. Its source is flisk-sh/portal-template; platform has a copy that nobody edits.

A site gives it a name, a secret and login's address. It uses only what a Worker, bun and node all have. It has no database.

### 2. One way to share it

The source is in `templates/shared` of flisk-sh/gel, with its tests. That way exists: a check fails on a changed copy, and the job that updates GEL brings the new file to every repo by itself.

`service-jwt.js` is shared today by a script in this repo. It moves to the same way, so that there is one and not two.

### 3. A check against the next copy

A GEL check finds a service that talks to GitHub's sign-in address, or signs its own cookie, outside the shared file. It only reports at first. When the last site has moved, it blocks.

### 4. One brief for work in many repos

When the same change is needed in more than one repo, the shared part is written and merged first. Only then does the work in each repo start.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. One source in GEL, exact copies with a check (chosen)** | Works today. No install step. A site can be read and run by itself | A change is one pull request for each repo, made and merged by the job |
| **B. An npm package** | Normal for most teams | Publishing, versions, and an install step in repos that have none. Two sites can still be on two versions |
| **C. A git dependency**, as chat has for this repo | No registry | Same as B, and each update is by hand |
| **D. A Worker in front of every site** that does the sign-in | No code in the sites | One more Worker on every request, which is what we have been removing. If it stops, everything stops |
| **E. One repo for all services** | Sharing is an import | A move of more than 15 repos and their deploys, to solve one file |

## Order of work

Each step is useful alone and can be the last one. One pull request for each repo and step.

| Step | What | What a person sees |
| --- | --- | --- |
| 1 | `flisk-session.js` in GEL, from the portal kit, with today's token. portal-template, platform and account use it | Nothing |
| 2 | host, fleet and analytics drop their own GitHub sign-in and use it. Then learn, grow, inference, ship, traces, jobs, founder, voto, chat | One more sign-in on each site |
| 3 | The Thor and GitHub-read flows leave login | Nothing |
| 4 | login gets its database: users and identities, then sessions, with OpenID Connect | One sign-in for all sites |
| 5 | account shows sessions, and "Sign out everywhere" | New page |
| 6 | The list of users for switching | One press to switch |
| 7 | The access table. The lists of names go | Nothing |
| 8 | Services store the user id: host and fleet first, then the vault, then the rest. The name tables are deleted | Nothing |
| 9 | Google, one site at a time, starting with a site that does not need GitHub | A second button |

- 0136 (download and delete) does not wait for this. It works with the GitHub id. Step 8 adds the user id to it.
- Google comes last because a person without GitHub can use a site only when that site **and the vault** know user ids.
- Steps 1 to 3 change nothing that is decided in older ADRs.
- The pull request that turns a part on also changes login's `PRIVACY.md` and is merged together with the shared page in flisk-sh/flisk.si (`privacy.md`). Google is named there only when step 9 goes live.

## Consequences

- A mistake in the shared file is a mistake everywhere. So its tests are in GEL, and a new version goes to platform first and to the rest a day later.
- Moving a site changes its cookie, so people sign in there once more.
- chat keeps one GitHub flow of its own, for access to repositories. That is a connection and not a sign-in, and moves to the vault separately.

## Decided by the owner

Option A (2026-12-22).
