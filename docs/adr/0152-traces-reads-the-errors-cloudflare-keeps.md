# 0152. Traces reads the errors that Cloudflare already keeps

Status: Proposed (2026-12-24). Waits for the owner. Nothing is built. Part of [.github ADR 0006](https://github.com/flisk-sh/.github/blob/main/docs/adr/0006-the-platform-course-finds-our-bugs.md). Next to [0149](0149-an-app-reports-errors-without-a-key.md) (products send) and [0150](0150-gel-reads-traces-with-a-github-oidc-token.md) (Trace watch reads).

## In short

- Cloudflare already keeps the errors of most of our Workers. Nobody reads them. Traces, which the fixing bot reads, does not know them.
- Traces should ask Cloudflare for them, at most once an hour, and put them into the same groups. Then every Worker is covered without changing its code.
- Traces stays the one central place. Its own client stays too: it knows things that Cloudflare cannot know.
- It is free. It needs one new read-only key, made and replaced by flisk-sh/secrets.

![Products send to Traces, the Learn course reports to Traces, and Traces asks Cloudflare; Trace watch reads the groups](0152-traces-reads-cloudflare.svg)

## Context

Measured on 2026-12-24.

| | Workers |
| --- | --- |
| With code, in our repositories | 53 |
| Keep logs at Cloudflare | 42 |
| Send to Traces | 13 |
| Only at Cloudflare | 29 |
| Neither | 11 |

Cloudflare held **398 errors of the last 7 days**. Traces had none of the largest ones:

| Worker | Error | Count |
| --- | --- | --- |
| flisk-bot | Flisk Jobs refuses its key, on every pass since the logs begin | 263 |
| flisk-ship | errors of apps that people deployed, not ours | 81 |
| flisk-ranker | a crash when a repository was renamed, and the failed requests that belong to it | 40 |
| flisk-chat | failed requests, and 4 times "exceeded CPU time limit" | 10 |

The CPU limit shows why both are needed. Cloudflare stops the Worker, so the Worker can never report it. The other way round, Cloudflare saw nothing wrong when Grow gave a hair salon a plan for software companies: the answer was a 200. Only our own client reported that.

What Cloudflare documents ([logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/), [queries](https://developers.cloudflare.com/workers/observability/query-builder/), [prices](https://developers.cloudflare.com/observability/pricing/)):

- Free plan: 0.5 GB a day, kept 7 days. Over the limit it stops collecting until 00:00 UTC. Extra use cannot be bought there, so there is no bill. Today we were at 11%, and no day of December reached the limit.
- There is a query API: `POST /accounts/{id}/workers/observability/telemetry/query`, 1,200 requests in 5 minutes, at most 2,000 events in an answer.
- Sending the logs on by push (Tail Workers, Logpush) needs the paid plan. So Traces must ask.

## Decision

1. **Traces asks, nobody pushes.** When the groups are read and the last look is more than an hour old, Traces asks Cloudflare. No timer is needed: the 5 cron triggers of the free plan are used, and Trace watch reads every 6 hours anyway.
2. **It asks for counts, not for logs.** One query: errors only, grouped by Worker, message and path, for the time since the last look. Tens of rows, not thousands. When Cloudflare does not answer, the groups are shown without it and say so.
3. **Only errors.** Uncaught exceptions, error lines, and a Worker stopped for CPU or memory. No list of requests, no address, no header, no user agent.
4. **The same cleaning as today.** Keys and ids are taken out, the query part of an address is dropped, and a path keeps only its known first part.
5. **Never the apps of other people.** For `flisk-ship`, only the host `ship.flisk.si`. For `flisk-login` and `flisk-account`, only the count and the kind of error, no message.
6. **No double count.** When a product already sent the same error itself, that row stays and Cloudflare's is left out.
7. **The key** may read Workers logs of our account and nothing else. flisk-sh/secrets makes and replaces it, and only the Traces Worker has it. GEL does not get it.
8. **The 11 Workers with neither** turn logs on. GEL has a rule for it (`wrangler-observability`); find out why it did not catch them.
9. **No new SDK.** The shared client in GEL (`templates/shared/trace`) and `POST /v1/trace` are the SDK and the API. Opening Traces to other people's apps is a product of its own and not part of this page.

## Options

| Option | Good | Bad |
| --- | --- | --- |
| **Traces asks Cloudflare (chosen)** | Covers 42 Workers at once, no code in them, sees a killed Worker, free | One new key. Up to an hour late. 7 days back at most |
| Put our client into the other 40 Workers | Knows the meaning of an error | 40 changes to make and keep. Still blind when a Worker is killed |
| The fixing bot reads Cloudflare itself | One step less | Two places with errors, no states or groups, and an account key in a public repository's workflow |
| Use Cloudflare's own Issues page | Nothing to build | It listed one problem, from October. It does not know our repositories |
| Tail Workers or Logpush | At once | Paid plan |

## Risks

- **Private text.** A Worker may print something a person typed into an error line. Rules 3 to 5 cut most of it. Traces stays behind the owner's sign-in, and Trace watch publishes no error text.
- **Noise.** One broken loop makes hundreds of rows. They become one group with a count.
- **The daily limit.** A loud Worker could use up the 0.5 GB, and then all are blind until midnight. Traces should show how much of the day is used.
- **Not checked:** the exact name of the token permission for this API. Cloudflare's permission page does not name one for it. If only a wide permission works, stop and come back to the owner.

## Order of work

1. This page, accepted by the owner.
2. secrets: the read-only key. Check the permission first.
3. traces: the question, the cleaning and the matching, with tests on saved answers that hold no real data.
4. The 11 Workers turn logs on.
5. Look at the first list by hand before Trace watch may act on it. For the first two weeks, groups that come only from Cloudflare go on the fix list and never cause a revert.
