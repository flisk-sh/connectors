# 0149. An app reports its errors to Flisk Traces without a key

Status: Proposed (2026-12-24). A draft for the owner. No code is written. Part of [.github ADR 0006](https://github.com/flisk-sh/.github/pull/110) (connect the products to Traces first). Adds to [0132](0132-platform-acts-for-a-person.md); it does not change how one service acts for a person.

## In short

- Today a new app needs a key that a person makes and pastes in two Workers. So most apps were never connected.
- Proposal: the app is named in its own Cloudflare binding to Traces. Cloudflare passes that name on and a caller cannot change it. There is no key to make, paste, replace or leak.
- It covers one thing: writing an error row. Reading Traces stays as it is.
- First four apps: Learn, Platform, Business and Ship.

![Today a person pastes a key into the app and into Traces. Proposed: the app's wrangler.toml names it, and Cloudflare tells Traces who calls](0149-an-app-reports-errors-without-a-key.svg)

## Context

Checked on 2026-12-24:

- Traces finds the app by its key: `TRACE_KEYS`, or one `TRACE_KEY_<APP>` secret for each app (`traces/src/index.js`, `appForKey`).
- In 14 days only inference, chat, bot, grow and gardener have rows. Learn, Platform, Business and Ship have no code that sends. Fleet, jobs and brain have the code and no rows; a missing key would look exactly like that, because the client is silent without one.
- The rotator in flisk-sh/secrets does not make Traces keys.
- A Cloudflare service binding can carry `props`. Cloudflare [documents](https://developers.cloudflare.com/workers/runtime-apis/context/#props) that they can be set only by someone who may deploy, that they are authentic, and that no key or signature is needed. A call over a binding [adds no request fee](https://developers.cloudflare.com/workers/platform/pricing/#service-bindings).
- Tried locally with Wrangler 4 and two Workers: Traces received `learn` from the binding although the event itself claimed another app, and a call to the public entry got no name.

## Decision

1. **Traces gets a second entry, `Intake`,** with one method, `report(event)`. It takes the app's name from `ctx.props.app` and never from the event. No name, or a name that is not lowercase letters, digits and dashes: refused. Everything after that is as today: the same allowed fields, the same cleaning, the same limit of 100 a minute for each app.
2. **An app connects with a few lines** in its `wrangler.toml`, and no secret:

   ```toml
   [[services]]
   binding = "TRACES"
   service = "flisk-traces"
   entrypoint = "Intake"
   props = { app = "learn" }

   [version_metadata]
   binding = "CF_VERSION_METADATA"
   ```

   The second block gives the commit. The shared deploy workflow already tags each version with it, and chat already reads it this way.
3. **One client, from GEL** (`templates/shared`, as gel ADR 0014 says). It sends a row when a request fails with 5xx, is refused with 429, throws, or is slow. It never delays or breaks an answer.
4. **What is sent:** the first part of the path, the status, the time, the commit, and for a thrown error its type, its cleaned message and the first place in our own code. **Never:** a full address or its query, a request or response body, a header, a name, an email, a prompt or an answer.
5. **The real error, not "500".** An app that catches an error itself gives it to the client before it answers. Learn, and the portal kit that Platform and Business share, do this in one place each.
6. **Platform and Business** get the client through portal-template, in one change. Each names itself in its own `wrangler.toml`.
7. **Keys keep working.** The eight apps that have sending code move when their copy of the client is replaced. The key code goes away after the last one.

## Options

| Option | Good | Bad |
|---|---|---|
| **Name in the binding (chosen)** | No secret at all; reviewed in a pull request; free | Works only between Workers in the same Cloudflare account |
| Keep one key for each app | Exists | A person makes and pastes it twice; a missing key is silent |
| The rotator makes Traces keys | No pasting | More work in secrets, for something Cloudflare already gives |
| Signed tokens (0129) | One way for every call between services | Made for acting for a person; a key pair for each app only to say "I failed" |
| Read Cloudflare's own logs instead | No change in the apps | Kept up to 7 days, and nothing reads them today |

## Risks

- **Whoever can deploy one of our Workers can name it as another app.** They could write false rows under that name. They could not read anything. A guard can check that the name matches the repository.
- **Order matters.** An app that names `Intake` before Traces has it cannot deploy. Traces goes first.
- **More rows.** The database is shared with jobs and is on the free plan. The limit for each app and the merging of repeats stay. The table had 389 rows in 14 days, so there is room; the count is taken again a week after the four apps are connected.
- **An error message can quote what a person typed.** The client cleans it and cuts it short, and Traces cleans it again. Nothing from Traces goes into a public pull request under this ADR.

## Order of work, after this is accepted

1. traces: `Intake`, with tests.
2. gel: the shared client, with tests.
3. learn, portal-template (then platform and business), and ship.
4. Prove it: one deliberate failure in each app, on a developer's computer, and then a look at the live table for the first real rows.
5. The other services that Platform shows, then the eight older senders.

## The owner decides

Accept this, or keep keys. Nothing else is open.
