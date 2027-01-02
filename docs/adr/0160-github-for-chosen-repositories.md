# 0160. GitHub for the repositories a person chooses

Status: Accepted (2026-12-25, by the owner). Built, and on since 2026-12-27 with the app "Flisk Chat Projects". The Workflows right was added on 2026-12-30 by [0177](0177-one-press-pull-requests-from-platform.md). This is a new access right. It changes the sign-in of the `github` connector in [0102](0102-migrate-github.md). Needed by [0159](0159-chat-works-on-a-projects-code.md).

## In short

- Flisk asks GitHub for **the repositories the person picks**, not for all of them. Private ones are possible too. A repository that was not chosen is not read and not changed, also when it is public.
- The person picks them on GitHub's own page and can take them back there.
- The key stays in the vault of connectors. The model, the browser and the computers of tasks never get it.

## Context

Chat asks GitHub for `public_repo` today. That is one switch for reading and writing in every public repository of the person, and nothing private. Chat keeps this key, sealed, for up to 30 days and copies it to the computer of each task, where commands chosen by a model run next to packages from the internet. Our [threat model](https://github.com/flisk-sh/.github/blob/main/docs/SECURITY.md) rates "text that an agent reads" as a high risk, because agents can write.

0102 planned a second app of the same kind for connectors. It is not registered yet, so we can still choose a better kind.

GitHub has two kinds of app ([comparison](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/differences-between-github-apps-and-oauth-apps)):

| | OAuth app (today) | GitHub App |
| --- | --- | --- |
| Which repositories | All public ones, or all with `repo` | The ones the person picks. |
| What it may do | One wide scope | Each right by itself |
| How long a key lives | No end by default | [8 hours](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), renewed for up to 6 months |
| Whose rights | The person's | Only what **both** the person and the app may do |

## Decision

1. **Register one GitHub App for people's code.** The `github` connector signs in with it, and acts as the person.
2. **It asks for these rights and no others:**

   | Right | For |
   | --- | --- |
   | Contents: read and write | Files, branches, commits |
   | Pull requests: read and write | Opening the pull request |
   | Issues: read | Reading the issue to fix (the connector does this today) |
   | Checks and Actions: read | Saying why a check failed |
   | Metadata: read | GitHub requires it |

   **Not asked: Workflows.** Files in `.github/workflows` [need this right](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app), so GitHub itself refuses a change to them. They can reach a repository's secrets. Administration and Secrets are not asked either.
3. **It is not the app of the review bot** (`github-app`). That one acts as a bot. Adding write access to it would ask everybody who installed it for more than they came for.
4. **The key lives in the vault** ([0007](0007-vault-and-refresh.md)), which already renews keys. **It ends 30 days after the person connected**, used or not, as Chat's own key does today. Then they connect again. No action returns it. `git_credential` is removed when chat no longer needs it.
5. **A computer gets a copy of the code, not a key.** connectors reads the repository and puts the files there. In the Chat of a project this holds from the day that `save_change` works (step 3 of 0159): Chat then puts no GitHub key on the computer, also not its old one. Otherwise the model could push by itself, and the yes of 0161 would mean nothing.
6. **Before each read and each write connectors asks GitHub again** whether this person chose this repository, and before a write also whether they can write to it. GitHub's key alone would read every public repository, so connectors checks it itself. The repository that Platform names is never proof.
7. **Ending it.** Disconnecting on `account.flisk.si` or the 30 days delete the key here and end it at GitHub. **Signing out of Chat ends it for Chat**, because this key can write: Chat then has to connect again. An outside agent that reads GitHub for the person goes on, as 0128 promises; it can never save a change (0161). When no outside agent uses the connection, signing out of Chat ends it at GitHub too, and so does the hourly cleanup after the last one is gone. Removing the app on GitHub has the same effect at the next call.

## What the person sees

1. In Chat: "To change `owner/name`, let Flisk into this repository." One button.
2. GitHub's page: pick the repositories. It opens in a new tab, because GitHub refuses to be shown in a frame.
3. Back in Chat: "Working on `owner/name`".

In an organisation, an owner of it may have to agree first. Chat then says that it waits for them.

The app must give short keys. connectors refuses a sign-in whose key would never end, and keeps nothing of it.

## What the owner has to do

- Run `./rotator/setup-app.sh projects` in flisk-sh/secrets and press "Create GitHub App" on the page that opens ([secrets ADR 0040](https://github.com/flisk-sh/secrets/blob/main/docs/adr/0040-apps-people-install.md)). Nobody sees or copies the app's secret: flisk-sh/secrets keeps it, checks the app's rights and gives connectors what it needs.
- Say yes to switching it on.

## Options

| Option | Verdict |
| --- | --- |
| **A. A GitHub App, acting as the person (chosen)** | Smallest access, private repositories, short keys, commits carry the person's name |
| B. Keep `public_repo` | No work, but all public repositories at once and nothing private |
| C. The OAuth scope `repo` | Private repositories too, but **all** of them at once. One leak is everything |
| D. The GitHub App acting as a bot | Works while the person is away. But GitHub then shows a bot, and we would have to check the person's rights ourselves |
| E. The person pastes a key | One more secret to make and copy, and easy to make too wide |

## Consequences

- People who connected GitHub in Chat connect once more. Outside a project the old way keeps working until the owner decides about it (0159).
- connectors signs in at providers without a secret today (`worker/src/oauth.js`). GitHub wants the app's secret, so the connector file names the app, and the Worker holds its id and secret.
- A break-in at connectors would reach the chosen repositories of everybody connected. Today connectors keeps no key that can write to code. The short key does not help against this, because the vault can renew it. The limits are the ones above: chosen repositories, no workflows, no administration.
- To check in the first test: that the four reads of today answer the same with the new key, above all the search over all pull requests of a person.
- The privacy pages of connectors, chat and account name the new access before it is switched on.
