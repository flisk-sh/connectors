# 0133. Switching accounts uses GitHub's account picker

Status: Proposed (2026-12-22). Applies rule 1 of [0126](0126-who-signs-in-where.md). Used by the platform of [0132](0132-platform-acts-for-a-person.md).

## In short

- Every Flisk site that signs in at `login.flisk.si` gets **Switch account** next to **Sign out**.
- It opens GitHub's own account picker. Flisk keeps no list of your accounts.
- Most people switch on `platform.flisk.si`. What they do from there, such as a deploy in ship, then runs as the new account, with nothing to build in ship for it.
- Each site has one account at a time. Nothing moves from one account to another.

## Context

People have more than one GitHub account, such as one for work and one of their own. Today they sign out of a Flisk site and hope that GitHub offers the other account.

What we have, and use again:

| Piece | What it does today | Changes here |
| --- | --- | --- |
| `login.flisk.si` | Says who the person is: a 60-second token with GitHub name and id. Stores nothing | Passes two more standard parameters to GitHub |
| A site's session cookie | One account per site, made from that token | Replaced on a switch, as on any sign-in |
| Platform, calls to services (0129, 0132) | Each call names one person, in `sub` | None. After a switch, `sub` is the new account |
| Connectors, calls with `fa1` (0006) | Each call names one person | None. Connections stay with the account that made them |
| flisk-sh/secrets | Makes and replaces the service keys | None. No new key or secret is needed |

GitHub's sign-in accepts `prompt=select_account`, which always shows its account picker, and `login`, which suggests one account ([GitHub docs](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)).

## Decision

### Login

`/start` accepts two parameters, with their names from OpenID Connect. Anything else in them is refused.

| Parameter | Value | Sent to GitHub as |
| --- | --- | --- |
| `prompt` | `select_account` | `prompt=select_account` |
| `login_hint` | a GitHub name | `login=<name>` |

A hint is never proof. Who the person is still comes only from GitHub's answer. Login still stores nothing (0001).

### Every site

1. **Show the account.** The page says which GitHub name is signed in, with "Switch account" and "Sign out".
2. **Cancelling changes nothing.** The old session is replaced only when the new sign-in is complete.
3. **An old tab cannot act for the new account.** A request that changes something carries the GitHub id the page was opened with. When the session has another id, the site answers 409 and the page says "You switched to B in another tab. Reload to go on." Without this, a Deploy pressed in a tab opened as A would run as B.
4. **The browser keeps nothing of the last account.** What a page saves in the browser is stored under the GitHub id, or deleted when the id changes.
5. **Switching is not signing out everywhere.** Running deploys, agents (0128) and connections of the old account go on.

### From the platform to a service

1. The platform's own buttons need nothing more: they already act for its signed-in account.
2. A link that opens a service's page adds `#account=<name>`. The part after `#` stays in the browser and is not sent to a server or its logs.
3. When that page is signed in as someone else, it says so and offers one button: "Continue as B". It never switches without a press, because any page on the web can make such a link.

### Not included

- **Joining two accounts into one.** Two GitHub accounts are two people to Flisk.
- **Sharing a project between accounts.** That is teams, and needs its own decision.

## Options

- **A. GitHub's picker, one account per site (chosen).** About ten lines in login. No stored data, no new secret.
- **B. Our own list of accounts, in a cookie at login.** Faster to switch. But if a pick there counts as a sign-in, anyone at that computer can become any account on the list. If it does not, GitHub is asked anyway and the list adds little. It can be added later without changing the sites.
- **C. One Flisk session for all sites.** One switch would change every site at once. But every site would ask login on each visit, out of the shared 100,000 requests a day, and one stolen cookie would open every site.
- **D. Several accounts open in one site**, with an account number in the address, as Google does. Every route of every site would have to know about it.

## Consequences

- Switching on the platform does not switch a service's own page. The "Continue as B" button covers the usual way there.
- A person whose second account is not signed in at GitHub signs in there first. Flisk cannot make that shorter.
- A switch is a new sign-in, so it also counts as the fresh one that 0132 asks for.
- Ship's session cookie holds only the name today. It needs the id too, so people sign in to ship once more after that change.
- Sites with GitHub sign-in code of their own (analytics, chat, fleet, host, inference, pages and others, found by search on 2026-12-22) get this when they move to login, step 5 of 0126. This is one more reason to move them, not a reason to copy it into them.
- The vault here is keyed by GitHub name (0126, consequences). Switching makes that neither better nor worse.

## To test before the code is merged

With two real GitHub accounts signed in to one browser:

1. `prompt=select_account` shows the picker, also when Flisk was approved before.
2. What `login=<name>` does when that account is signed in, and when it is not. If it does not choose the account, "Continue as B" uses the picker too.

## Order of work

One pull request each:

1. login: the two parameters.
2. platform: the account menu, and the old-tab check.
3. ship: the same, with the id in its session, and "Continue as B".
4. account, then the other sites on login, one by one.

## To decide

1. Option A?
2. May the platform come first, before ship? Recommended: yes, most people will switch there.
