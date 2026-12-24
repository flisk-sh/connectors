# 0151. One project for all products, a practice account, and switching

Status: Accepted (2026-12-24, by the owner). Nothing here is built yet. It adds to [0132](0132-platform-acts-for-a-person.md) and [0129](0129-service-tokens-are-jwt.md). It does not change [0139](0139-switch-between-users.md). It answers decisions 6 and 7 of [.github ADR 0006](https://github.com/flisk-sh/.github/blob/main/docs/adr/0006-the-platform-course-finds-our-bugs.md).

## In short

### Now

![Now: the same site is typed again in Platform, Business, Ship, Analytics and Grow; Founder has no site; practice has nothing](0151-now.svg)

### Proposed

![Proposed: Platform keeps the project; Ship and Analytics read it through a signed call and keep working without it; a practice session has its own data and the demo provider](0151-proposed.svg)

The owner found three gaps. This page closes each with what Flisk already has. **There is no new product and no new service.**

1. **Project.** Platform already keeps projects. It keeps them badly (no edit) and nobody reads them. Fix that, and let Ship and Analytics read the list over a signed call, with a "pick a project" choice next to their own field. A service still works when Platform is down.
2. **Practice.** A practice mode on the person's own user, in Platform, with its own data, no GitHub id, no key and no cost. Money and public actions go to the demo provider that Fleet already has. It ends by itself.
3. **Switching.** Already accepted (0139). What is left is login's list and the user id in services. It is step 4 of 0145. Nothing new is decided.

## Context

Read from `main` of each repository on 2026-12-24. The facts of the earlier review held, except where marked.

| Product | What it asks for | Where it keeps it |
| --- | --- | --- |
| Platform | name, site and/or repo | One Durable Object per person (`github:<id>`), at most 50. Fields `id`, `name`, `site`, `repo`, `created`. Only `GET`, `POST`, `DELETE`: **no edit**. A new site or repo is a `POST`, and the only "same" test is site **and** repo equal, so adding the missing half makes a **new** project. Nobody else reads it |
| Business | site | Its own Durable Object per person, at most 20, `site` unique |
| Ship | repo | D1 `projects` (`owner`, `repo`, `user_login`). Platform already calls it (0132) |
| Analytics | domain | D1 `sites`: `domain` is the key, `owner` is a name. One domain has one owner in all of Flisk |
| Grow | site address, keywords | D1 `sites` by `user_id` |
| Founder | business name, idea | D1 `businesses`: no site and no repo column |
| README Score | a repo or a pasted README | Nothing. No sign-in |
| Live Preview | nothing: it is a GitHub Action in the person's repo | Nothing |

- **Different from the earlier review:** Platform stores a missing site or repo as an empty string, not as nothing. README Score and Live Preview have no signed-in field today, so they have nothing to pick into. They are not in the first steps.
- Platform ADR 0001 rule 4: no service moves in; if Platform is down, every service works. That is why a read must be optional.
- 0132 lets Platform call five services. Nothing lets a service call Platform. That is the new direction here, and it needs a caller list and keys, like every other caller.
- ADR 0141 keeps "is this mine" in each service. A project id is therefore a pointer, never a right.
- [.github ADR 0003](https://github.com/flisk-sh/.github/blob/main/docs/adr/0003-product-names.md) holds new Business features until three owners used version one for a week. Business waits.
- Practice today: Fleet's demo provider says "No machine, no account, no cost", but its pages need a GitHub sign-in. `chat-e2e` is a fleet caller locked to the login `flisk-chat-e2e`: the proven way to let a program act without a person's password. In production a learner needs a real provider key (ADR 0006).

## Decision

### 1. The project is a record in Platform

**The record.**

| Field | Rule |
| --- | --- |
| `id` | Random, made once, **never changes**. Existing ids are kept as they are |
| `name` | Up to 60 characters |
| `site` | One public `https` origin, or none |
| `repo` | `owner/name` on GitHub, or none |
| `links` | Up to 8 of `{kind, url}`; `kind` is one of `x`, `linkedin`, `youtube`, `instagram`, `mastodon`, `other`; public `https` pages only |
| `created`, `updated` | Times |

At least one of `site` and `repo` is needed, as today. A site is unique inside one person's list, and so is a repo.

**Not in it:** keys, tokens or cookies of any provider; deploy state; visitor numbers; plans and ticks; a business's idea or numbers (Founder); costs; other people. Those stay in their service. A service may keep a project id next to its own row, as a pointer.

**What changes in Platform (A1).** An edit (`PATCH`) that keeps the id. Adding the missing site or repo edits the project and does not make a second one. A page that shows the same person's project once, with a link to each service that has a pointer to it.

**Calls (A1, A2).** A service calls Platform with a 60-second token (0129) for one person and one action. Platform finds the person by the GitHub id in `sub_id` and refuses a token without it (0136).

| Action | What it does | May call |
| --- | --- | --- |
| `project_list` | Returns the person's records: `id`, `name`, `site`, `repo`, `links` | `ship`, `analytics`, later `grow`, `business`, `readme-score` |
| `project_add` | Adds a record with a site or a repo and nothing more. Only from a button the person pressed in that service ("Save to my projects"). Never edits or deletes | `ship`, `analytics` |

The caller list is a reviewed file in Platform, as `service-callers.js` is in Ship. The keys come from flisk-sh/secrets. Without a key a service sends nothing, and Platform's own page still works. No call deletes or edits a record: only Platform's own page does that, so a bad service cannot damage the cabinet.

**How a service offers it.**

- Next to its own input: "Pick one of your Flisk projects" and the field as it is today. Picking only fills the field.
- The list is asked when the form opens, not on every page. It waits 2 seconds, is kept for 60 seconds, and on any failure the field is simply an ordinary field. A save never waits for Platform.
- Counting: a call over a service binding may count in the free 100,000 requests a day (0138 asks the same). Measure it before step A3 and write it in ADR 0019 in flisk-sh/gel.

**How the old lists meet, without a migration.** Nothing is copied and nothing is deleted.

1. A service adds an empty `project_id` column that nothing needs.
2. When it shows a row, it may say "This is your Flisk project *X*" if the repo is equal, ignoring case (Ship), or the host is equal, ignoring `www` and the path (Analytics). Two matches or none: it says nothing and never guesses.
3. The pointer is written only when the person presses "Link" or picks a project.
4. Business's 20 sites and Grow's lists stay as they are until their own step.
5. Founder gets nothing. A business is not a website.

**Switching and projects.** The list is the active user's. After 0145 step 3 Platform's object is found by the user id, with the GitHub id kept for old rows. Nothing moves between two users.

**First two services: Ship, then Analytics.** Ship is already called by Platform (0132, its own `project_list` and `project_create`), its key is the repo, and Platform's deploy button already depends on it. Analytics asks exactly one field, the domain, which is also the key in its table, and 0132 step 3 already lists it. Both have a signed-call file and a place for a caller. Grow is third, because it belongs to the Business door that is on hold. README Score is fourth, and only for a signed-in person.

**What each product asks for.**

| Product | Today | After |
| --- | --- | --- |
| Platform | Site and repo, no edit | Same fields, edit, links. The one place to type |
| Ship | Repo | Pick, or type. First |
| Analytics | Domain | Pick, or type. Second |
| Grow | Site address | Pick. Third |
| README Score | Repo or text | Pick when signed in. Fourth |
| Business | Site, own list of 20 | Pick, after the three-owner week (0003) |
| Founder, Live Preview | Not a site, or a workflow | Nothing |

### 2. Practice: a mode of the person's own user

**What it is.** A practice **session** in Platform. It has `mode=practice`, and it has **no GitHub id**. Every route of Platform that touches a person's real data finds the person by that id, so such a route refuses a practice session without any new check. A practice session reaches only routes that are marked practice-safe.

**Where the data goes.** Under an owner key `practice:<practice id>`. The colon cannot be in a GitHub name, and a service builds the key itself from the token. It never takes an owner from the request. So a practice session cannot name a real person's rows, and a real name `practice-x` cannot be mistaken for a practice id.

**How a service knows.** The signed token (0129) gets one more claim, `mode: "practice"`, set only by Platform or Learn. It also gets its own header type, `flisk-service-practice+jwt`: a service with an older copy of the token file ignores an unknown claim, but refuses an unknown type. So a service that has not taken the new file fails closed, and the order of the rollout does not matter. A service reads it only to **narrow** what is allowed, never to widen it: its caller list marks each action `practice: true` or not. A token without `mode` acts as today.

**What is allowed in practice.**

| Allowed, in the practice owner | Refused |
| --- | --- |
| Platform projects, edits, checks of public sites | Any provider key, adding or reading one |
| Ship: create a project, deploy to the **demo provider**, stop | A real deploy, a public address, a short name, `pod_share` |
| Fleet: demo pods only | A pod on any real provider |
| Analytics: a practice site that never receives visits | A real domain, a token or snippet that works |
| | Inference keys, Host, anything with a price, any message to a real person |

The test is the rule of 0132 rule 2: if an action costs money or makes something public, it is refused in practice, or it goes to the demo provider.

**How it ends.** Each practice row has an end time: 24 hours for a session made by Learn, 7 days for a person's own, renewed by use, at most 30 days. Each service deletes by that time (a Durable Object alarm in Platform, an hourly cleanup, as fleet has for due computers). "Reset practice" on Platform deletes it at once. "Delete my data" (0136) deletes it too. It is never in "Download".

**Who can start it.**

- **A person.** Presses "Practice" in Platform or in the Learn course. They need a real sign-in, as for everything else. Practice removes the provider key and the public deploy, not the sign-in.
- **An agent with a person.** The person connects it as in 0128. A new scope, `practice`, narrows it to practice mode. No password and no pasted secret: the OAuth connection is the one that exists.
- **An agent with no person** (the course as a test, ADR 0006). Learn is a caller, like `chat-e2e`: its own key from flisk-sh/secrets, and an allowed list of **practice-only** actions. Learn asks Platform for a practice session and gets a practice id, `practice-` and 12 random hex characters, that exists in no provider and no login. It lasts 24 hours, with a limit on rows and calls, and a limit on sessions per day. If Learn's key leaks, the damage is some empty practice rows.

**What does not change.** `login` is not touched: no shared test user, no password, no new way to sign in. A shared test user would put two learners in one set of data, and could never be deleted. Practice data cannot reach a person's real data, because it has no GitHub id and its owner key is not a real one. A practice session cannot spend: the cost-making actions are not on its list.

### 3. Switching: only the remainder of 0139

0139 stays as accepted. What is left, by 0145:

| Piece | Where | Order in 0145 |
| --- | --- | --- |
| The five rules of 0133 on every site: who is signed in, 409 for an old tab, storage under the id | Platform, Ship, then others | Whatever of 0133 steps 1 to 3 is not live yet (not checked here) |
| User id in every service | Services | Step 3 |
| Login's list of up to five users, "Switch account", "Use another account", "Sign out this / all" | login | Step 4, with Google |

Two links with this page: a practice session is never carried to another user on a switch, and the project list follows the active user.

## Options

| Question | Option | Verdict |
| --- | --- | --- |
| Project | **A. Platform owns it; services read over signed calls, optional (chosen)** | Uses what exists (0132, 0129, Platform's own list). Nothing breaks when Platform is down |
| | B. A new service "projects" | Rejected: the owner does not want a new product, and it is one more thing that can be down |
| | C. Each service keeps its own list, with a sync | Rejected: this is how we got six lists. Two writers need a rule for who wins |
| | D. The browser stores the last site and fills every form | Rejected: gone on the next computer, and cannot say "which repo" |
| Practice | **A. A practice session on the person's own user (chosen)** | Own data, ends by itself, no change at login |
| | B. One fixed test user | Rejected: learners share data, it cannot be deleted, and an agent would need its password or a special way into login |
| | C. A demo provider in each service | Kept for what costs money (Fleet's exists). Alone it does not give separate data or an end time |
| Switching | Do what 0139 says | Not reopened |

## Risks

- **Platform becomes the place every service asks.** It is optional, short, and cached for 60 seconds. If it is down, the field is an ordinary field.
- **Platform is a new target.** `project_list` gives a service a list of one person's site and repo, nothing secret. A caller can only list and add, and only for a person in a signed token.
- **A wrong "this is your project".** Only an exact match shows it, and a pointer is written only by a press.
- **A practice rule forgotten in one service.** A service that has no `practice: true` action refuses the token. The safe default is "no".
- **Learn's key makes practice sessions at will.** Limits per day, 24 hours, no cost. A practice session cannot spend or reach a real person.
- **Free quota.** Each session and each call is a request in the shared 100,000 a day. Measure first (see above).
- **Two shared copies.** `service-jwt.js` is copied into every service. The `mode` claim goes in through the sync script and its CI check, never by hand.

## Order of work

![Order: three lanes that do not wait for each other: project, practice, switching](0151-order.svg)

Each step is its own pull request. A, B and C do not depend on each other and can run in different repositories at once.

**A. Project.**

1. A1 platform: edit, links, the caller list and `project_list`, `project_add`. Contract tests.
2. A2 secrets: key pairs for `ship` and `analytics` as callers of Platform.
3. A3 ship, A4 analytics: the pick, the soft match, the pointer. Each can start against the contract of A1, in parallel. Measure the request count first.
4. Later: Grow, README Score, Business.

**B. Practice.**

1. B1 the shared token file: the `mode` claim, and a refusal when a caller list has no `practice` for an action.
2. B2 platform: the practice session, the practice object with its end time, "Reset practice".
3. B3 ship and fleet: a practice caller, and the demo target. Checked on 2026-12-24: Ship cannot deploy to Fleet's demo provider. The demo pod only echoes, so a clone and a health check cannot work, and it has no public address. Practice in Ship stops at "create a project" until Ship has a practice target of its own that shows the steps of a deploy and starts nothing.
4. B4 learn: the Practice button, and the agent's practice id.

**C. Switching.** Only 0145 steps 3 and 4. No work is added by this page.

## Decided by the owner

Accepted on 2026-12-24, as recommended:

1. **Which two services first?** Ship, then Analytics.
2. **May an agent with no person get a practice session from Learn?** Yes: 24 hours, practice only, with limits. Without it the course cannot be tested overnight.
3. **Does a person need to sign in to practice?** Yes. It keeps abuse and deletion simple.
