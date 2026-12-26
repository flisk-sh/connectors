# 0139. Switching between users happens at Flisk Login

Status: Accepted (2026-12-22). Needs [0138](0138-one-session-table.md). It replaces option A of [0133](0133-switch-accounts.md). The five rules for every site in 0133 stay. [0163](0163-switch-accounts-on-every-site.md) raises five users to 20 and brings switching to every site.

## In short

- login can hold up to five signed-in users in one browser. "Switch account" shows them, and one press switches.
- "Use another account" opens GitHub's or Google's own picker, as today.
- A switch changes one site. Dangerous actions still ask for a recent sign-in.

## Context

0133 chose GitHub's picker because login stored nothing. It works, but only for GitHub. With Google next to it there would be two pickers, and the person would have to remember which account lives where.

0133 also turned down our own list (its option B): "If a pick counts as a sign-in, anyone at that computer can become any account on the list." That was right without a session table. Nobody could end such a session, and no site could ask how old the sign-in was. 0138 gives us both.

## Decision

1. login's cookie holds one secret for each signed-in user in this browser, five at most. Each has its own row, its own end, and its own **Sign out**.
2. "Switch account" on a site opens login's page with these users: name, and GitHub or Google. A press returns to the same page of the site as the other user.
3. **A pick is not a fresh sign-in.** The time of the last real sign-in goes along unchanged. So "delete everything" after a pick still asks GitHub or Google.
4. "Use another account" goes to the provider with `prompt=select_account`.
5. Signing out offers "this account" and "all accounts in this browser".
6. From 0133 we keep: the page shows who is signed in, cancelling changes nothing, an old tab gets 409, the browser stores nothing under the wrong user, and a link from another site never switches without a press.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. A list at login, a site has one user at a time (chosen)** | One press. GitHub and Google in one list. Sites change nothing | On a shared computer the next person can pick any user that is still signed in |
| **B. Only the provider's picker**, as today | Nothing stored | One picker for each provider. Two more presses |
| **C. Several users open at once in one site**, with a number in the address, as Google does | Work side by side | Every route of every site has to know about it |

## Consequences

- The shared computer is a real risk. It is the same one that GitHub and Google have. The limits are the 30 days, "Sign out everywhere", and rule 3.
- Two users stay two users. Nothing moves between them. Working together is a team (0141).

## Decided by the owner

Option A (2026-12-22).
