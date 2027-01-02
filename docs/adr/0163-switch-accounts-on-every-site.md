# 0163. Switch between any accounts, on every Flisk site

Status: Accepted (2026-12-26, by the owner). Built on 2026-12-27: step 1, and from step 3 the list of up to 20 accounts, on 17 sites. "Sign out everywhere" ends that list, not the sites that are open. Steps 2, 4 and 5 are not built. It extends [0139](0139-switch-between-users.md): 20 accounts and not five, two more kinds of account, and every site. It keeps the five rules of [0133](0133-switch-accounts.md). It adds two ways to sign in to [0137](0137-a-flisk-user.md) and changes the order in [0145](0145-what-is-built-next-for-users-and-their-data.md).

## In short

### Now

![Now: Platform, Business and Ship have Switch account; 15 other sites on Flisk Login have no button; four sites have a GitHub sign-in of their own; only GitHub accounts work](0163-before.svg)

### Decided

![Decided: every site has Switch account, which opens one list at Flisk Login with GitHub, Google, Flisk and agent accounts, 20 at most](0163-after.svg)

1. **Any account.** The list can mix GitHub, Google, Flisk and agent accounts. A Flisk account needs no GitHub.
2. **Up to 20 accounts** in one browser. At 20 the page says so and links to [flisk.si/contact](https://flisk.si/contact) to ask for more.
3. **Every site** that has sign-in gets the same "Switch account".
4. **One public list of sites** at login, shown on account too. It says which sites have sign-in and which have switching. A site that is not on the list cannot use Flisk Login, so the list cannot fall behind.

## Which sites have what

Read on 2026-12-26: the code on `main` of every flisk-sh repository, by search, and the live sign-in address of each site that could be opened.

- **Button**: the person sees "Switch account".
- **Picker works**: the site's sign-in address already opens GitHub's account picker when it gets `?switch=1`. Such a site needs the button and the old-tab check, and no change in its sign-in.
- **Old-tab check**: a tab opened as A cannot act after a switch to B (0133, rule 3).

### Sites that use Flisk Login

| Site | Sign-in | Button | Picker works | Old-tab check |
| --- | --- | --- | --- | --- |
| [platform](https://platform.flisk.si) | yes | **yes** | yes | yes |
| [business](https://business.flisk.si) | yes | **yes** | yes | yes |
| [ship](https://ship.flisk.si) | yes | **yes** | yes | yes |
| [account](https://account.flisk.si) | yes | no | in the shared file, not tried live | no |
| [ads](https://ads.flisk.si) | yes | no | in the shared file, not tried live | no |
| [analytics](https://analytics.flisk.si) | yes | no | yes | no |
| [chat](https://chat.flisk.si) | yes | no | yes | no |
| [fleet](https://fleet.flisk.si) | yes | no | yes | no |
| [founder](https://founder.flisk.si) | yes | no | yes | no |
| [grow](https://grow.flisk.si) | yes | no | yes | no |
| [host](https://host.flisk.si) | yes | no | yes | no |
| [inference](https://inference.flisk.si) | yes | no | yes | no |
| [jobs](https://jobs.flisk.si) | yes | no | yes | no |
| [learn](https://learn.flisk.si) | yes | no | yes | no |
| [traces](https://traces.flisk.si) | yes, Flisk's own people only | no | yes | no |
| [voto](https://voto.flisk.si) | yes | no | yes | no |
| [games](https://games.flisk.si) | yes, with its own session code | no | **no** | no |
| [ranker](https://ranker.flisk.si) | yes, with its own session code | no | **no** | no |

Two more places use Flisk Login for one step and keep no signed-in page: [connectors](https://connectors.flisk.si), where a person allows an agent, and [flisk.sh](https://flisk.sh), for the Premium trial key. The Flisk Browser app for Mac signs in through login too, with one account for each browser profile.

Not counted: Trends carries the same menu code, but nobody signs in there, so its button never shows. The portal template is a demo.

### Sites with a sign-in of their own

| Site | How a person signs in today | What it needs |
| --- | --- | --- |
| publish.flisk.si | Its own GitHub app | Move to Flisk Login (0126) |
| [tools](https://tools.flisk.si) and the roadmap | Through publish, for one hour | Follow when publish has moved |
| [diagram](https://diagram.flisk.si) | Its own GitHub app, and it asks for access to public repositories | Sign-in moves to login. The access becomes a connection (0126) |
| [code](https://code.flisk.si) | A page of its own | Not in this ADR. Decide with that repository |

### Compared

| | Now | After step 1 | After all steps |
| --- | --- | --- | --- |
| Sites with "Switch account" | 3 of 18 | 18 of 18 | 18, and publish, tools, roadmap and diagram |
| Kinds of account | GitHub | GitHub | GitHub, Google, Flisk, agent |
| Where the accounts are listed | At GitHub | At GitHub | At Flisk Login |
| Accounts in the list | What GitHub allows | What GitHub allows | 20, more on request |
| Presses to switch | Menu, then GitHub's pages | The same | Menu, then the account |
| Where to see all sites | Nowhere. Account names 4, login names 3 | One list, on login and account | The same |

## Context

- 0139 decided the list of users at login. It is not built. Today "Switch account" opens GitHub's own picker, so it can never show an account that is not at GitHub.
- The owner has accounts that have no GitHub: mailboxes of Flisk, and the agents of flisk-sh/bot.
- `login` knows a user by a GitHub number only. Its sign-in token carries the GitHub name and number, and every site refuses a token without them.
- The list of sites is written by hand in two places, and both are out of date: account names Chat, Grow, Learn and Analytics, login names Grow, Chat and Learn. 18 sites use it.
- Flisk is on Cloudflare's free plan. There a Worker can send mail only to [addresses verified in our own Cloudflare account](https://developers.cloudflare.com/email-service/platform/limits/), so not to any new person.

## Decision

### 1. Four kinds of account

A row in the list is one Flisk **user** (0137). They differ only in how a person proves that it is theirs.

| Kind | How it is proved | For whom |
| --- | --- | --- |
| **GitHub** | GitHub, as today | Anyone who deploys or works with code |
| **Google** | Google, as 0137 decided | Anyone with a Gmail or Google Workspace address |
| **Flisk** | A [passkey](https://www.w3.org/TR/webauthn-3/): the fingerprint, face or PIN of the person's own device. No password, no email | Anyone, without another company |
| **Agent** | It has no sign-in of its own. Its owner opens it from their list | The owner of the agent |

**A Flisk account.**

- It is made with a name and a passkey. The person is then asked for a second passkey, or for ten recovery codes, before the account keeps anything.
- The name is only for showing. A name with `@` in it is refused, so nobody can look like the owner of an address that they did not prove.
- GitHub or Google can be added to it later, by hand, as in 0137 part 3. Two users are never joined because an email looks the same.
- New tables in login: `passkeys` (public key, user id, day added) and `recovery_codes` (hashes). Both go on the list of 0137 part 7, so a deletion cannot miss them.

**An agent account.**

- Made on account.flisk.si by a signed-in user, who becomes its owner. An agent account cannot own another one.
- The list shows it as "Agent", under its owner. login writes down who opened it, and the person sees that record on account.
- It is for a person who acts as the agent on a site. It gives the agent itself no access. Programs keep using 0128 and 0129.
- Deleting the owner deletes it too.

### 2. The list

As 0139 decided: login keeps it, for one browser. A press returns to the same page as the other user, and only that site changes. What this ADR adds:

- **20 accounts, not five.** The number is counted in one browser, agent accounts included.
- **More on request.** With 20 accounts, "Add account" gives way to: "You have 20 accounts in this browser, the most we allow. Need more? Write to us." The link goes to [flisk.si/contact](https://flisk.si/contact) and works without GitHub. Flisk then sets a higher number on that user at login. A browser gets the highest number of the users signed in there.
- **50 is the end, also on request.** login's cookie has one secret for each account, 43 characters each. 50 make about 2.2 KB, and browsers must accept only 4 KB in one cookie.
- **Each row** shows a picture, the name, the kind, and "Needs GitHub" when this site cannot work without it. Accounts can be removed one by one. With more than eight there is a search field.
- **A new computer starts with an empty list.** One sign-in must not open 20 accounts. Agent accounts come along with their owner.

### 3. Every site

Every site in the first table gets, from the shared `flisk-session.js` (0142):

1. The name of the account now in use, "Switch account" and "Sign out".
2. The old-tab check, and the other rules of 0133.

games and ranker first change to the shared file. publish and diagram move to Flisk Login, and tools and the roadmap follow publish.

A site that needs GitHub says so. Ship deploys from GitHub, and Pages puts a page under a GitHub name. A Flisk or Google account that opens such a site is asked to add GitHub (0137 part 4).

**What the "flisk.si" project does.** It owns the sidebar and header of Platform, Business and Grow. Platform and Business have the button, so nothing changes in step 1. Grow needs the button in its header. In step 3 the menu shows the kind of account next to the name. The address behind the button stays the same.

### 4. One list of sites

- `sites.json` in flisk-sh/login has one line for each site: name, address, who may sign in, whether it needs GitHub, and whether switching works.
- `login.flisk.si/sites` shows it as a page, and `/sites.json` gives it to programs. account.flisk.si shows the same list in place of its own four names.
- **It is also the lock.** `/start` sends a person back only to a site on the list. Today it accepts nearly every `flisk.si` address. For the first week a missing site is only written to the log, so that no sign-in breaks. The two one-step places above, the Mac app's return address and the outside companies in `CLIENT_ORIGINS` stay allowed.
- A daily check opens the sign-in address of each site and compares it with the line. When they differ, it fails and names the site.

### 5. The first accounts

When steps 3 and 4 are live, the owner adds these to their own list. Each needs their own sign-in or press. No address is written here, because this repository is public.

| Account | Kind |
| --- | --- |
| The owner's personal mail account | Google |
| GEL's mailbox | Flisk |
| Flisk's public contact mailbox | Flisk |
| The two agents with a mailbox in flisk-sh/bot | Agent, owned by the owner |

None of them gets admin rights by being on the list. Who may open a closed site stays with 0141.

## Options

### How a Flisk account is proved

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Passkey (chosen)** | Free. We store no address and no password. A copied sign-in page gets nothing | A person who loses every device and the recovery codes loses the account |
| **B. A code by email** | Everyone knows it. The address itself is the account | New people cannot get mail on our free plan, so a paid plan or one more company that sees every address. An address can pass to someone else. We would store personal data that 0137 chose not to have |
| **C. A password** | Nothing to explain | Stolen lists, weak passwords, and a reset that needs email anyway |

### Where the list of accounts lives

| Option | Pros | Cons |
| --- | --- | --- |
| **A. In each browser, at login (chosen, 0139)** | One stolen sign-in opens one account and its agents | Add the accounts again on a new computer |
| **B. With the person, on every device** | Add once | One stolen sign-in opens all 20. It joins users that 0137 keeps apart |
| **C. Only GitHub's picker, on every site** | Nearly built | Never shows an account without GitHub |

### How to give the button to 15 sites

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Button now with GitHub's picker, the list later (chosen)** | People get switching in days. The button does not change when the list comes | Until step 3 it switches GitHub accounts only |
| **B. Wait for the list** | One change that people see | Months without a button on 15 sites |

## Order of work

Each line is its own pull requests. Each site goes on its own.

| Step | What | Needs | People get |
| --- | --- | --- | --- |
| 1 | The button and the old-tab check on the 15 sites. chat, learn and account first | Nothing | Switching between GitHub accounts on 18 sites |
| 1 | `sites.json`, the page at login, and the same list on account | Nothing | One place that shows every site |
| 2 | publish and diagram move to Flisk Login, then tools and the roadmap | Nothing | The same sign-in there |
| 3 | Sessions and the list at login, for 20 accounts | 0138, 0140 | One press to switch. "Sign out everywhere" |
| 4 | The user id in every service | Step 3 | Nothing to see |
| 5 | Google, Flisk and agent accounts, one site at a time, first where GitHub is not needed | Step 4 | Any account |

Step 4 is the long one. Every service that finds its rows by GitHub name or number has to change first. Otherwise a person without GitHub signs in and has nowhere to keep anything.

The first accounts of part 5 therefore cannot be added today, apart from any that already exist at GitHub.

## Consequences

Good:

- One button with one meaning on every site.
- Nobody has to remember which sites share the sign-in.
- Flisk stops depending on GitHub to know a person.

Bad:

- 20 signed-in accounts in one browser are worth more to a thief than one. The limits of 0138 and 0139 stay: 30 days, "Sign out everywhere", and a new sign-in before anything very sensitive.
- login gets passkeys and recovery codes, the most sensitive code in Flisk. It needs its own security review before step 5.
- A Flisk account costs nothing to make, so it is easy to make many. Free limits that count GitHub accounts, such as the Premium trial and free AI use, stay with GitHub until each has a rule of its own.
- A higher number of accounts is set by hand. That is fine for a few requests a month.

## Decided by the owner

1. A Flisk account is proved with a passkey (2026-12-26).
2. The button and the list of sites come first, the new kinds of account later (2026-12-26).
