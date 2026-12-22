# 0143. Flisk Business shows a signed-in owner the visitor numbers of their own sites

Status: Proposed (2026-12-22). Needs a decision from the owner of Flisk. Uses [0129](0129-service-tokens-are-jwt.md) and [0132](0132-platform-acts-for-a-person.md). Ties to [0137](0137-a-flisk-user.md) to [0142](0142-session-code-has-one-source.md), [flisk-sh/analytics ADR 0001 to 0003](https://github.com/flisk-sh/analytics/tree/main/docs/adr) and [flisk-sh/business ADR 0001](https://github.com/flisk-sh/business/blob/main/docs/adr/0001-four-answers-for-an-owner.md) (its point 4 sends this question here).

## In short

- Today [business.flisk.si](https://business.flisk.si) only says whether the Flisk Analytics tag is on your site. It shows no numbers. This is the biggest missing piece of "see your visitors" in [.github ADR 0003](https://github.com/flisk-sh/.github/blob/main/docs/adr/0003-product-names.md).
- Proposal: Business becomes a **second caller of Analytics**, next to the gateway, with the same signed 60-second token that 0132 gives the platform. It may do two reads and nothing else.
- Analytics keeps both checks it has today: the person must be invited, and the site must be theirs.
- A person who is not invited sees what they see now, plus one line on how to ask. Nothing new is stored for them.
- No new kind of login, no new token format, no new database. One new caller key pair, one entry in a reviewed list, one new tab in Business.

## Context

What exists, checked in the code on 2026-12-22:

| Part | Fact |
| --- | --- |
| Analytics sites | A row `sites(domain, owner, created)`. The owner is a GitHub name. `people(login, github_id)` stops a name that passed to someone else from getting the rows (analytics ADR 0003) |
| Analytics access | Invite only: `ALLOWED_LOGINS`, checked for a cookie, an API key and a service token alike |
| Analytics service tokens | `src/service-jwt.js` and `src/service-callers.js` already accept a JWT from a caller on a reviewed list. Today only `connectors` is on it, `why: approved`. Public keys come from flisk-sh/secrets |
| Analytics reads | `GET /api/sites` gives, for each of the person's sites, visitors per day for 30 days, the 30 days before, and the change. `GET /api/stats` gives one site in detail. Both are cached 5 to 60 minutes inside Analytics |
| Business | Signed-out use works. Sign-in comes from the shared session file ([0142](0142-session-code-has-one-source.md)); a Durable Object `Sites` holds a person's saved sites, plan id and ticks |

So the missing part is small: Analytics can already be asked by a signed caller for one person. Business is not on its list.

## Decision

### 1. How Business proves which person is asking

Business signs a JWT for each call, as 0129 says and with 0132's limits:

| Claim | Value |
| --- | --- |
| `iss`, `act.sub` | `business` |
| `sub` | the signed-in person's GitHub name now. After 0137, their `usr_` id |
| `sub_id` | their numeric GitHub id ([RFC 9493](https://www.rfc-editor.org/rfc/rfc9493)), so a name that moved to someone else gets nothing |
| `aud` | `https://analytics.flisk.si` |
| `scope` | `list_sites` or `site_stats`, one per call |
| `why` | `person`: the person opened the Visitors tab. No timer and no model starts a call |
| `exp` | 60 seconds. `jti` is unique |

- The person is taken **from Business's session cookie only**. A browser never sends a name or a token of its own. The call goes from the Business Worker to Analytics over the existing service binding, with no `Origin` header, which Analytics's `serviceJwtOf` already requires.
- A signed-out visitor has no `sub`, so there is nothing to sign. Business does not call Analytics for them. The same holds for a guest name (`anon-…`): Analytics refuses it.
- Business holds its own private key. Analytics holds only the public half. flisk-sh/secrets makes and replaces both, like for every other caller (0129, 0132 rule 6).
- This is the 0132 mechanism with a new caller, not a new mechanism. Its "fresh sign-in" rule is for actions that change something; these two only read, so an ordinary Business session is enough.

### 2. How Analytics checks that this person owns that site

Nothing new. Analytics runs the checks it already runs for a service token:

1. The caller is on the list and the scope is on its list.
2. The person is invited.
3. The GitHub id matches the one stored for that name (analytics ADR 0003).
4. For `site_stats`, the site is in `sites` with this person as owner. `list_sites` only ever returns the person's own rows.

Business never sends "the site is theirs". It only says who is asking and for what. A site in Business that is not an Analytics site of this person gets "not yours" and no numbers. To add a site to Analytics the person still uses Analytics; Business has **no** `add_site`.

### 3. Which numbers leave Analytics

Only what an owner already sees for their own site, and nothing about a single visitor.

| May leave | Never leaves |
| --- | --- |
| `list_sites`: for each site, visitors per day for 30 days, the total, the change against the 30 days before | Single visits, the log, IP addresses, cities, the click map, stuck visitors, install snippets, API keys |
| `site_stats` with `range` 7d or 30d and `parts` limited to `pages` and `channels` (top 10 each): visitors, page views, top pages, where people came from | Any other part. Analytics refuses parts outside this list for this caller |

The caller list holds these limits (`actions: ['list_sites', 'site_stats']`, parts and range checked by the route), so widening them is a reviewed change in Analytics, not a setting in Business. Business shows the numbers in plain words ("120 people visited, 18 more than last month"), never as a table for developers.

### 4. People who are not invited

- Analytics answers 403 `not_on_the_list`. Business turns it into: "Flisk Analytics is by invitation for now. Your site check works. To see numbers, ask for an invitation." with a link to ask (`hello@flisk.sh`, the address Analytics already gives).
- Business never invites, never adds to `ALLOWED_LOGINS`, and never tries again on its own. It remembers nothing about the refusal beyond one line in the person's own Durable Object ("not invited") for 24 hours, so a reload does not call again.
- Opening Analytics to everybody is a different decision (0132, step 3, says so). This ADR works unchanged when it happens, and then also when 0141's `access` table replaces `ALLOWED_LOGINS`.

### 5. What is stored, and for how long

| Where | What | How long |
| --- | --- | --- |
| Business, the person's own Durable Object | The last answer of `list_sites` or `site_stats`: numbers only, with the time it was read | 30 minutes, then it is thrown away and read again when needed |
| Business | The "not invited" line | 24 hours |
| Analytics | One log line per call: caller, name, scope, `why`, `jti`. It already writes this | As long as Cloudflare keeps Worker logs. No numbers in it |
| Nowhere | The token, the cookie, any visitor row | Never stored. Tokens are never logged or put in a URL |

"Delete my data" in Business removes the cached numbers with everything else. It does not touch Analytics: the numbers there belong to Analytics and its own deletion (analytics ADR 0003 and 0136).

### 6. How access is taken back

Each of these works alone, and the first four need no change in code:

| Who | How | Works when |
| --- | --- | --- |
| The owner | Removes the site in Analytics | The next read, at most 30 minutes (the cache) |
| The owner | "Delete my data" or sign out in Business | At once |
| Analytics admin | Takes the person off the list (later, off `access`) | The next read, at most 30 minutes. Business drops the cache on a 403 |
| Analytics admin | Removes Business's public key | At once, for everybody. This is the stop button if Business is taken over |
| Analytics admin | Removes `business` from the caller list | The next deploy of Analytics |

The cost of this decision, as in 0132: if someone takes over the Business server, they can read the numbers of **any invited person's own sites** for 60-second tokens until the key is removed. They cannot add, change or delete anything, and cannot read a single visitor. This is why the "never leaves" column exists.

### 7. What it costs in Cloudflare requests (free plan only)

All Workers share 100,000 requests a day. This design adds requests only when an invited owner opens the Visitors tab.

- Per read: one call from Business to Analytics (service-binding calls count as a request on the called Worker, so one more). Analytics already caches the answer for 5 to 60 minutes. Its SQL calls go to the Analytics Engine API and are not Worker requests.
- Business's cache of 30 minutes means at most **48 reads per person per day**, even if the tab is reloaded all day. A real owner opens it a few times a day.
- Today: 3 owners at a few reads a day is **under 50 extra requests a day**, about 0.05% of the limit. The ceiling is 48 for each invited owner; 100 invited owners at full use would be 4,800, under 5%.
- Signed-out people, people who are not invited and people with no sites make **no** call, except one read for a person who has never been refused (then the 24-hour line).
- Nothing polls. There is no timer, no refresh while a tab is open, and no call from the static pages.
- Before the build is called done, the number is measured with the method of [gel ADR 0019](https://github.com/flisk-sh/gel/blob/main/docs/adr/0019-the-account-stays-under-the-workers-limit.md) and written into this ADR. If it is above 1% of the day, the cache grows to 2 hours.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Business as a second caller with the 0129 token (chosen)** | Reuses a mechanism that is accepted, built and running. Standard JWT. Both checks stay in Analytics. A small, reviewed list of what is allowed | Business holds a signing key. Takeover of Business reads numbers of invited owners |
| B. Go through the gateway (`connectors`, `why: approved`) | Nothing new in Analytics | The gateway is for models and their approvals (0134). A person who opens a tab would have to approve a read. Business would depend on the gateway being up |
| C. Token exchange at login (RFC 8693): Business trades the person's session for a token for Analytics | The textbook answer. Business holds no key. Fits 0140 | Login is not yet a token service. Today it would mean building login's part first. The 0129 token is already a profile of it, so we can move there later |
| D. The person pastes an Analytics API key into Business | Nothing new in Analytics | Long-lived key in a third place. 0127 removed this on purpose. An owner of a bakery does not make API keys |
| E. Business reads Analytics's data itself | Fewer hops | Two copies of the ownership and invitation rules. Business would need rights on Analytics's data |
| F. Keep a link out to Analytics | Nothing to build | The owner of a bakery meets a developer tool. What we have today, and why this ADR exists |

## Order of work (nothing is built before the owner accepts)

Each step is its own pull request and useful alone.

1. flisk-sh/secrets: key pair for `business`, test call at `/fs1/check` (analytics ADR via secrets ADR 0033).
2. Analytics: `business` in `CALLERS` with `list_sites` and `site_stats`, `why: ['person']`, parts and range limits, and tests for each refusal in the table above.
3. Business: sign and read `list_sites` through the binding, the Visitors tab, the "not invited" text, the 30-minute cache. No features beyond it, and not before three owners have used version one for a week ([.github ADR 0003](https://github.com/flisk-sh/.github/blob/main/docs/adr/0003-product-names.md), step 4).
4. Measure the requests and write the number here.

## What the owner decides

- **Option A**, with only the two reads and the limits in point 3?
- Is a cache of 30 minutes right? (Longer saves requests, shorter shows newer numbers.)
- Does this wait for the three-owners week, or may steps 1 and 2 start now? (They add no feature to Business.)

Recommendation: A, 30 minutes, steps 1 and 2 may start after acceptance, step 3 after the week.
