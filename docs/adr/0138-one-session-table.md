# 0138. One table of sessions, checked at most every 15 minutes

Status: Accepted (2026-12-22). Needs [0137](0137-a-flisk-user.md).

## In short

### Before

![Before: chat, ship and platform each keep a signed cookie for 7 to 30 days; nobody can see or end them; a stolen cookie works until it expires](0138-before.svg)

### After

![After: a site checks its own cookie by itself, and asks login once in 15 minutes, or at once before a sensitive action, whether the session is still open](0138-after.svg)

- login keeps one row for each sign-in and one for each site opened from it.
- account shows them: "Chrome on a Mac, signed in on 3 December, used on chat and ship", with **Sign out** and **Sign out everywhere**.
- A site still checks its cookie by itself. It asks login only once in 15 minutes for each active person.
- Signing in to a second Flisk site no longer goes to GitHub.

## Context

Each site makes a signed cookie and remembers nothing. That is cheap, and it has a price: a session cannot be ended. If a laptop is stolen, its cookies work for up to 30 days. The only way out is to change a site's secret, which signs out everybody.

[0133](0133-switch-accounts.md) turned down one shared session (its option C) for two reasons, and both are still right:

1. Asking login on every request would use up the 100,000 requests a day that all our Workers share.
2. One stolen cookie would open every site.

So the question is how to get a central table without these two.

## Decision

### 1. The tables, in login's database

```sql
CREATE TABLE sessions (          -- one browser, one user
  id_hash TEXT PRIMARY KEY,      -- SHA-256 of the value in the cookie. The value itself is never stored
  user_id TEXT NOT NULL,
  device TEXT NOT NULL,          -- "Chrome on a Mac". No IP address
  signed_in INTEGER NOT NULL,    -- when GitHub or Google last proved it
  last_day TEXT NOT NULL,        -- the day it was last used, written once a day
  expires INTEGER NOT NULL,      -- 30 days
  ended INTEGER
);
CREATE TABLE site_sessions (     -- one site opened from that browser
  sid TEXT PRIMARY KEY,          -- random. It goes into the site's own cookie
  session TEXT NOT NULL,
  site TEXT NOT NULL,            -- https://chat.flisk.si
  created INTEGER NOT NULL,
  ended INTEGER
);
```

### 2. Two cookies with two jobs

| Cookie | On | Opens |
| --- | --- | --- |
| Login's | `login.flisk.si` only | Lets a person sign in to a site without GitHub |
| A site's | that site only | That site |

**Never a cookie for all of `.flisk.si`.** Visitors publish their own pages on `pages.flisk.si`. A shared cookie would be sent there too, and any site with a hole would open all the others. Both cookies use the `__Host-` prefix, which makes the browser keep them to one host.

A site's cookie is a JWT signed with that site's own secret. It holds the user id, `sid`, the time of sign-in and the time of the last check.

### 3. When a site asks login

| Situation | What happens |
| --- | --- |
| Last check under 15 minutes ago | Nothing. The site checks its own signature |
| Older | One call to login: is `sid` still open, and what may this user do (0141)? The site renews its cookie |
| A sensitive action: delete, add a key, spend money, start a computer | Always one call |
| A very sensitive one: delete everything, add a way to sign in | Also a sign-in from the last hour. If older, the person signs in again |
| login does not answer | Pages keep working for one hour. Sensitive actions are refused |

So "Sign out everywhere" works at once for anything that can do harm, and within 15 minutes for the rest. If login is down, up to an hour.

### 4. What it costs

- Up to 4 calls an hour for each person who is active on a site. 100 people, each one hour a day on two sites, are about 800 calls.
- The call goes through a service binding, from one Worker to another inside Cloudflare. Cloudflare says that such calls "do not incur additional request fees" ([pricing](https://developers.cloudflare.com/workers/platform/pricing/#service-bindings)). It does not say whether they count toward the free 100,000 a day. **We measure this before the second site moves**, and add the result here and to the quota plan (ADR 0019 in flisk-sh/gel).
- Database: a few rows for each sign-in and one a day for each session. The free plan allows 100,000 written rows and 5 million read rows a day.
- Old rows are deleted by the first request of each hour. The account has no free timer left.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Local check, and login every 15 minutes (chosen)** | Can be ended. Few calls. A short failure of login is not seen | Up to 15 minutes late on harmless pages |
| **B. As today, signed cookies only** | No calls at all | A session cannot be seen or ended |
| **C. Ask login on every request** | Ends at once | Doubles the traffic. Every site stops when login stops |
| **D. login tells each site** when a session ends ([Back-Channel Logout](https://openid.net/specs/openid-connect-backchannel-1_0.html)) | A standard. Fast | Every site needs its own table of sessions, which is what we want to get rid of. A lost message leaves a session open |
| **E. One cookie for `.flisk.si`** | Simplest to build | See part 2 |

D can be added later for one site without changing the others: `sid` is the same field in that standard.

## Consequences

- Signing out of a site ends that site. "Sign out everywhere" ends the user's sessions in every browser.
- **login's cookie is worth more than a site's cookie.** A thief with it can open any site for up to 30 days, or until the person ends it, but nothing in the "very sensitive" row.
- The device name is personal data. It is listed on the privacy page and deleted with the user. Ended sessions are deleted after 30 days.
- Agents are not in this table. They have their own list (0128). Account shows both on one page.

## Decided by the owner

1. 15 minutes (2026-12-22). 5 minutes would triple the calls, 60 would make "Sign out everywhere" feel broken.
