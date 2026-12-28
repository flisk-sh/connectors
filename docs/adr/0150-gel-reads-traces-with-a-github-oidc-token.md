# 0150. The GEL job that reads error groups proves itself to Traces with GitHub's own token

Status: Accepted (2026-12-24, by the owner). Part of [.github ADR 0006](https://github.com/flisk-sh/.github/blob/main/docs/adr/0006-the-platform-course-finds-our-bugs.md), decision 5 (Trace watch). Next to [0149](0149-an-app-reports-errors-without-a-key.md), which is about writing errors; this one is about reading them. It does not change [0129](0129-service-tokens-are-jwt.md) or [0132](0132-platform-acts-for-a-person.md).

## In short

- A GEL job, Trace watch, runs every 6 hours in GitHub Actions and must read error groups from Traces (`GET /api/groups`, traces PR #90). Today Traces lets in only a signed-in login from `ADMIN_LOGINS`, or a request with `ADMIN_KEY`. A job has no login, and `ADMIN_KEY` would be a long-lived secret with the power to read everything.
- GitHub gives every Actions job a short-lived signed token that says which repository, which branch and which workflow file it runs from. Traces checks that token against GitHub's public keys. **There is no key to make, paste or replace.**
- The identity may do one thing: read `GET /api/groups`. It cannot read events, cannot change a group, and cannot write.
- The real cost: whoever can get a change into the Trace watch workflow on gel `main` can read the groups. Section "Risks" says how big that is.

![Today: a signed-in person or ADMIN_KEY. Proposed: the gel job asks GitHub for a token for the audience https://traces.flisk.si, sends it to Traces, and Traces checks it with GitHub's public keys](0150-gel-reads-traces-with-a-github-oidc-token.svg)

## Context

Checked on 2026-12-24.

- **Traces today** (`traces/src/index.js`): `/api/events` and `/api/graph` answer 404 unless the request has `Authorization: Bearer <ADMIN_KEY>` or a session of a login in `ADMIN_LOGINS` (now one name). `/api/groups` is added by traces PR #90 with the same access. `traces.flisk.si` answers a Worker 404 to an anonymous request and sends no Cloudflare Access header, so it is not behind Access.
- **gel** is a public repository (id 1459851765, owner id 278132201). It has one ruleset, "GEL required", on `main`: required status checks only. No review is required. The merge job in gel merges `claude/*` pull requests when every check is green.
- **Rules of this organisation:** the Cloudflare plan is free and stays free; keys are made and replaced by flisk-sh/secrets and never pasted by hand; the owner wants no new keys to look after.
- **What GitHub documents** ([OpenID Connect reference](https://docs.github.com/en/actions/reference/security/oidc), [events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)):
  - A job needs `permissions: id-token: write` to ask for a token. Without it the token cannot be requested. The permission gives no other access.
  - The job asks the runtime at `ACTIONS_ID_TOKEN_REQUEST_URL` (with `ACTIONS_ID_TOKEN_REQUEST_TOKEN`) and may add `&audience=<value>`. Without it, `aud` is the URL of the organisation.
  - The issuer is `https://token.actions.githubusercontent.com`. The keys are at `/.well-known/jwks`. The discovery document lists `RS256` as the only signing algorithm, and lists the claims below.
  - Claims we use: `iss`, `aud`, `exp`, `nbf`, `iat`, `repository`, `repository_id`, `repository_owner_id`, `ref`, `ref_type`, `event_name`, `workflow_ref` (the path of the workflow file with its ref), `runner_environment` (`github-hosted` or `self-hosted`).
  - The default `sub` is built from names and a ref. Repositories created after 15 July 2026 get a longer `sub` with the owner and repository ids. A person can also change what `sub` holds. **We do not read `sub`**, so none of this can break the check.
  - A `schedule` event runs only the workflow file on the default branch, at the last commit there.
  - In a pull request from a fork, secrets are not passed and `GITHUB_TOKEN` is read-only.
  - The JWKS answer carries `cache-control: public, max-age=3600` (seen with `curl` on 2026-12-24).
- **What Cloudflare documents** ([limits](https://developers.cloudflare.com/workers/platform/limits/), [Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/), [service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/), [service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)): the free plan allows 50 subrequests for each request, so one JWKS fetch is no problem. Web Crypto lists RSASSA PKCS1 v1.5 for `verify()` and `importKey()`, which is RS256, so Traces needs no library. A service binding is a Worker-to-Worker call. A service token is a Client ID and a Client Secret for an app that sits behind Access.
- **Not verified in the docs:** how long GitHub's token lives (I found no number; Traces will not rely on one, see rule 4), and whether a pull request from a fork can obtain an `id-token: write` token (the pages above do not say). It does not matter here: such a token would have `ref` = `refs/pull/<n>/merge`, and rule 7 refuses it.

## Decision

1. **Identity.** The caller is the job `trace-watch` in `flisk-sh/gel`. Nothing else is accepted on this path.
2. **What it may do.** `GET /api/groups` and nothing else. Not `/api/events`, not `/api/graph`, no POST. Changing a group's state stays with a person for now. Every other path keeps today's rule and ignores this token.
3. **How the job gets the token.** The workflow sets `permissions: id-token: write` on that one job (not the whole workflow), asks the runtime for a token with audience `https://traces.flisk.si`, and sends it as `Authorization: Bearer <token>` on that one request and no other. It never prints the token.
4. **What Traces checks, in this order.** Cheap checks come first and nothing is fetched before the token has the right shape.
   1. The header has a bearer token of at most 4 KB with three parts. If not, it is not this kind of token: today's rules apply (`ADMIN_KEY`, session).
   2. Header: `alg` is `RS256` and has a `kid`. Anything else is refused. `none` and `HS256` are never accepted.
   3. Claims of the unverified body, only to refuse early: `iss`, `aud`, `repository`, `ref` as in the table below. Nothing is ever accepted on these.
   4. The `kid` is looked up in the cached keys. If it is unknown, Traces fetches the JWKS **at most once a minute** and looks again. A still unknown `kid` is refused. This stops a stream of invented `kid`s from making Traces call GitHub.
   5. The signature, with Web Crypto.
   6. Only now are the **verified** claims trusted and checked:

   | Claim | Must be |
   |---|---|
   | `iss` | `https://token.actions.githubusercontent.com` |
   | `aud` | `https://traces.flisk.si` |
   | `exp`, `nbf` | not past, not future, with 60 seconds of slack for clocks |
   | `iat` | at most 10 minutes ago. This is our own limit and does not depend on GitHub's lifetime |
   | `repository_id` and `repository_owner_id` | the ids of `flisk-sh/gel` and of `flisk-sh` (a renamed or recreated repository does not pass) |
   | `repository` | `flisk-sh/gel` |
   | `ref` and `ref_type` | `refs/heads/main` and `branch` |
   | `event_name` | `schedule` or `workflow_dispatch` |
   | `workflow_ref` | `flisk-sh/gel/.github/workflows/trace-watch.yml@refs/heads/main` (the exact file) |
   | `runner_environment` | `github-hosted` |

5. **Where the allowed values live.** In `[vars]` of traces' `wrangler.toml`, as one JSON text, for example `READERS`. They are public identifiers, not secrets, and a change is a pull request. **No secret exists** for this path. `ADMIN_KEY` is not given to gel and is not touched.
6. **What a wrong token gets:** the same `404 {"error":"not found"}` as an anonymous request. Traces says nothing about which check failed. The reason goes to a short line in its own log, with no token in it.
7. **A pull request cannot read.** Tokens from a pull request or any other branch carry another `ref`, and are refused at the `ref` check. A manual run (`workflow_dispatch`) of a branch is refused the same way.
8. **GitHub is down.** Keys stay cached for an hour, and a stale key is kept up to 24 hours when a refresh fails. With no usable key, `/api/groups` answers 404 for this caller (it fails closed). Writing errors, the page and every other path do not use GitHub and keep working.
9. **Private text stays private.** The error text in a group can quote what a person typed (see 0149). Trace watch never writes group text into the Actions log, a pull request, an issue or a public file. It writes only the key of the group, the count, the repository and the app, as ADR 0006 decision 8 says.
10. **A second job later** gets its own entry in `READERS`, with its own `workflow_ref`, its own list of paths and, if we want, its own audience. It never shares the entry of Trace watch. A job that needs write access needs its own ADR first.

## Options

| Option | Good | Bad for us |
|---|---|---|
| **1. GitHub OIDC token (chosen)** | No secret anywhere. Short-lived, tied to a repository, a branch and a file. Free. The check is about 80 lines on Web Crypto. Works with the rule that secrets are made by the rotator, because there is nothing to make | Traces depends on GitHub's keys (cached, fail closed). Anyone who can change the workflow file on gel `main` can read. A new check to write and test |
| 2. `ADMIN_KEY` as a gel Actions secret, replaced by flisk-sh/secrets | Simple. Traces code does not change | One key that reads everything, and the same key opens the whole admin path. A new secret in secrets, a new grant, a new thing to replace. Any step of any job in gel that gets the secret can use it anywhere |
| 3. A read-only key for each job, made by the rotator | Narrow power. Fits the rotator model | The rotator does not make Traces keys today (0149). It needs new work in flisk-sh/secrets and a new secret in each reading repository. Still a key to leak, replace and forget |
| 4. Signed tokens as in 0129 and 0132 | One format for service calls. 60 seconds. Checked by `jose`, as in the other services | Made for one service acting for a person (`sub`, `act`, `scope`, `why`). It needs a private key for gel, held as an Actions secret and replaced by the rotator, and a public key list in Traces. It fits well if we ever want the job to act for a person. Here no person is acting, and the point is to have no key |
| 5. Cloudflare Access service token | Cloudflare checks it before the Worker runs | Traces is not behind Access today, and putting it behind Access changes the sign-in page and the login Worker's flow for the owner. The token is a Client ID plus a Client Secret, so it is a key again. I did not check the free-plan limits of Zero Trust; do not take this option without checking them |
| 6. A GitHub App installation token, checked by calling the GitHub API | Uses an identity we already have (the GEL App) | The token gives write access in many repositories, and the job would send it to Traces, a second service that can then leak it. Traces would call GitHub on every read and share a rate limit. Needs the App's key in gel, which is a secret |
| 7. Push, not read: Traces writes the groups to a GitHub branch, or publishes a file | The job needs no proof to Traces | Traces then holds a token that writes to GitHub, which is a key. A published file is public, and groups are private data |
| 8. A Cloudflare service binding from a Worker | No key, as in 0149 | **Not possible.** gel runs in GitHub Actions, not in a Cloudflare Worker, so it cannot hold a binding. Only a Worker could use it |

## Risks

- **Who can run a workflow on gel `main`.** Anyone who can merge to `main`, and the merge job for `claude/*` pull requests. The ruleset requires status checks and no review. So a pull request that changes `trace-watch.yml`, passes the checks and is merged would send the token anywhere its author chose, and Traces would give it the groups. What it could read is only the groups: the error groups of our own apps, cleaned, and not a key or a secret. The same people can already change what gel does in other repositories, so this adds little power, but it does add a way to read private error text. The owner should decide whether a change to `trace-watch.yml` needs a review (a rule for that file, or a CODEOWNERS entry). I did not check what the free plan allows for path rules.
- **Any step in the job can ask for the token.** A third-party action in that job could ask for one with our audience. The job uses only actions pinned to a commit, and the job holds no other secret.
- **Replay.** A stolen token works until it expires, and Traces refuses any token older than 10 minutes. It can read groups and nothing else. Traces does not remember used tokens (`jti`); that would need storage, and the harm is small.
- **Clock.** The 60 seconds of slack covers small differences. A larger difference makes reads fail closed, which Trace watch reports in its own log.
- **GitHub's keys change.** An unknown `kid` makes one refresh at most once a minute. If GitHub changes keys, the next read after a minute works.
- **A scheduled workflow stops by itself** in a public repository after 60 days with no activity (GitHub's rule). gel has activity every day, so this does not apply now, and Trace watch should say so in its log if it ever happens.
- **The repository is recreated or renamed.** The ids in `READERS` stop matching and reads fail closed until a pull request changes them. That is intended.

## Order of work

1. This ADR, reviewed and accepted by the owner (done, 2026-12-24).
2. traces: the check and `READERS`, with tests that make their own throw-away key pair in memory (no real key, no network). Each row of the table has a test that refuses a token with that claim wrong, and one that accepts a good token. The tests also cover an unknown `kid`, `alg: none`, and a down JWKS.
3. gel: Trace watch adds `permissions: id-token: write` to its job and asks for the token. **Until step 2 is live, the job reads nothing and says so in its log** ("Traces does not accept a job token yet; nothing read"). The same line is written if `ACTIONS_ID_TOKEN_REQUEST_URL` or the request token is missing, as happens when `id-token: write` is not granted.
4. Prove it: one run of `workflow_dispatch` on `main` reads groups; the same workflow on another branch, and a call with no token, get 404.
5. A second job, if one is needed, gets its entry in `READERS` by its own pull request.

## Decided by the owner

Accepted on 2026-12-24 as written: option 1, with this one-route list (`GET /api/groups` only). Trace watch may not change a group's state.

Still open: whether a change to `trace-watch.yml` on gel `main` needs a review (the first risk). This page recommended nothing, so nothing changes until the owner says so: today it needs green checks and no review.
