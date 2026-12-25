# 0131. The Flisk CLI signs in like any outside agent

Status: Accepted (2026-12-24, by the owner). Not built yet. Applies rule 4 of [0126](0126-who-signs-in-where.md) and [0128](0128-outside-agents-sign-in.md) to the Flisk CLI. [0153](0153-flisk-login-opens-the-browser.md) (proposed) changes what the person sees, computers without a browser, and signing out.

## In short

- The CLI runs on the person's computer, so it cannot keep a Flisk secret. It signs in with OAuth on `connectors.flisk.si`, as 0128 describes.
- One sign-in can later cover other services, such as fleet.
- A deploy still needs a yes in the browser, because we cannot tell a person typing `flisk ship` from an agent running it.

## Context

0126 has a rule for people in a browser, Flisk apps, Flisk services and outside agents. It does not name the CLI. The CLI is made by Flisk, but it runs where anyone can read its files, like an outside app.

Coding agents run shell commands. A question in the terminal proves nothing: an agent can answer it.

## Decision

- **Sign-in:** authorization code with PKCE `S256`. The CLI opens the browser and listens on `http://127.0.0.1:<random port>` for the answer (RFC 8252). 0128 already allows this address.
- **Consent:** the person ticks `ship`. The page cannot prove that the program is really the Flisk CLI, so it says "an app on this computer".
- **Rights:** the same as `agent` in 0128: `read` and `write`, never `approve` or `manage`.
- **Approval:** for a deploy, the CLI opens the waiting change on `account.flisk.si` and waits up to the 10 minutes of 0005.
- **Where the tokens live:** the system keychain. Without one, a file only that user can read. Never in the project folder, a log or an error message.
- **Signing out:** `flisk logout` ends the connection on the server, then deletes the tokens. `account.flisk.si` can end it too.
- **No browser, or CI:** not in the first version. The CLI says so and stops. RFC 8628 (a code typed on another device) is the standard to look at later.

## Options

- **A. OAuth on the gateway (chosen).** Already decided for outside agents. No second sign-in system.
- **B. Let `login.flisk.si` return to `127.0.0.1`.** Its token lasts 60 seconds and is for one site. Ship would then have to issue its own long-lived keys.
- **C. Paste a key from ship's page.** Easy to build, but keys end up in shell history, and it is one more key per service.
- **D. Reuse the person's `gh` token.** It gives Flisk far more GitHub access than a deploy needs.

## Consequences

- `flisk ship` cannot be finished from the terminal until 0128 is built. Its first version opens ship's page instead and needs no sign-in here.
- Any program running as the person can read the CLI's tokens. It can then read ship projects and ask for deploys, but not approve them.
- One more click per deploy. A push to a live project needs none.

## To decide

May the person tick "do not ask again for this repository"? Recommended: not in the first version.
