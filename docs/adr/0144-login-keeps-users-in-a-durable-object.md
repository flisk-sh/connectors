# 0144. login keeps its users in a Durable Object

Status: Proposed (2026-12-23). It changes where [0137](0137-a-flisk-user.md) and [0138](0138-one-session-table.md) keep their tables. The tables themselves do not change.

## In short

A **Durable Object** is a small piece of Cloudflare that belongs to one Worker and has its own SQLite database. login would keep its users in one, instead of in a D1 database.

### What is live today

![login sends the person to GitHub, gives the site a signed note for 60 seconds, and stores nothing](0144-before.svg)

### What was planned, and why it does not work

![The deploy asks Cloudflare for an eleventh database, is refused, and the old login stays live](0144-blocked.svg)

### What is proposed

![The login Worker keeps users in its own Durable Object in the EU; no other service can reach it](0144-after.svg)

## Context

- 0137 puts users and identities in a D1 database of login's own. It was built in flisk-sh/login#80.
- The first deploy failed: "You have reached the maximum number of D1 databases for your account." The free plan allows [10 databases](https://developers.cloudflare.com/d1/platform/limits/), and the Flisk repos name ten others. We stay on the free plan.
- Until this is decided, login cannot deploy any change. Sign-in works on the version from before.
- The privacy pages already say login keeps a user. That is not true until this is built.

## Decision (proposed)

1. One Durable Object class, `Users`, with SQLite storage. login uses **one** object of it.
2. It is created in the [`eu` jurisdiction](https://developers.cloudflare.com/durable-objects/reference/data-location/), so the data is stored and processed in the EU.
3. It holds the same tables as 0137, and later the sessions of 0138. The code of the object creates them when it starts.
4. The D1 block leaves `wrangler.toml`. Sign-in, `/person-data` and the deletion list stay as they are, and call the object.
5. A sign-in still works when the object does not answer, as today with D1.

## Pros and cons of a Durable Object

| Pros | Cons |
| --- | --- |
| Free plan: [100,000 requests, 5 million rows read and 100,000 rows written a day, 5 GB](https://developers.cloudflare.com/durable-objects/platform/pricing/), shared by the whole account | Those limits are shared with every other Durable Object in the account |
| Does not use one of the 10 databases | One object does one thing at a time. Cloudflare gives about [1,000 requests a second](https://developers.cloudflare.com/durable-objects/platform/limits/) as a soft limit |
| Only login's code can reach it. No other service can be given a binding to the data by mistake | No `wrangler d1` commands. The data is viewed in the dashboard's [Data Studio](https://developers.cloudflare.com/durable-objects/observability/data-studio/), not from the terminal |
| No database to create, and no new right for the deploy token | A change of the tables is our own code, not `schema.sql` applied by the deploy |
| Can be kept in the EU | It lives in one place, so a sign-in far from Europe takes a little longer |
| Reading and writing in one object cannot collide | After the first deploy that adds it, login [cannot roll back](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) to a version from before it |

## Options

| Option | Good | Bad |
| --- | --- | --- |
| **A. Durable Object (proposed)** | Free, private to login, can be built now | The cons above |
| **B. Tables in an existing D1 database**, for example the one of inference, fleet, host and voto | Smallest code change | Four other services could read and change every user. 0137 says only login writes them |
| **C. Delete a database to make room** | Keeps the code as it is | Each of the ten is named by a repo. A deletion cannot be undone |
| **D. Paid plan** | No limit of 10 | Flisk stays on the free plan |
| **E. No users for now** | login deploys at once | Stops 0137, 0138 and everything after them. The privacy pages must be taken back |

## Consequences

- flisk-sh/login changes its storage and its tests. No site changes.
- Sessions (0138) add one object request for each check, at most one per person, site and 15 minutes.
- The deploy step that creates D1 databases (flisk-sh/.github#96) stays for other services.
