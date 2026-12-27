# 0167. The owner makes a GitHub App from a phone, and no key is seen or stored on the way

Status: Proposed (2026-12-27), built and waiting for the owner. It touches secrets. Changes how [secrets ADR 0040](https://github.com/flisk-sh/secrets/blob/main/docs/adr/0040-apps-people-install.md) is started, and [secrets ADR 0043](https://github.com/flisk-sh/secrets/blob/main/docs/adr/0043-make-apps-without-a-computer.md) is its other half. Part of [0164](0164-work-that-needs-no-computer-of-the-owner.md).

## In short

- Today the owner runs a script on a computer, and a page on that computer catches GitHub's answer. If anything goes wrong after the press, the App exists and its key is lost. On 2026-12-26 this happened to both Apps.
- Instead, the owner starts a job on GitHub, opens a link on any device and presses GitHub's button. The job in flisk-sh/secrets gets the key. Nobody else can read it.

## Context

Checked in GitHub's documentation on 2026-12-27:

- An App is made from a [manifest](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest): a signed-in person sends a form, presses a button, and GitHub returns a code to an address we name. The address may be on a public site. The code has to be exchanged within an hour.
- The [exchange](https://docs.github.com/en/rest/apps/apps#create-a-github-app-from-a-manifest) returns the private key, **to whoever holds the code**. So the code is as secret as the key.
- For an App that exists, a new key is made [on its settings page](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps) and downloaded as a file. We found no API for it.

So an agent cannot make an App or a key alone, and should not. What we can remove is the computer.

## Decision

1. **A job `setup-app.yml` in flisk-sh/secrets**, started by hand on `main`, in the environment `rotation`. One run can make several Apps from a fixed list.
2. **The job opens the door.** It first proves that it can save a secret. Then it makes a pair of keys that lives only in its memory, and sends the public one and the manifests to `POST /setup/app`, with the token GitHub signs for the job. connectors accepts only that repository, branch, workflow file and environment, in the way of [0150](0150-gel-reads-traces-with-a-github-oidc-token.md) (`worker/src/github-job.js`).
3. **The owner opens `connectors.flisk.si/setup/app`**, always the same address, and signs in with login.flisk.si. Only the GitHub ids in `SETUP_OWNERS` are let in. The page shows each App's name and rights, and a button that sends the manifest to GitHub.
4. **GitHub returns the code to `/setup/done`.** connectors encrypts it with the job's public key at once and keeps only that. It never logs the address with the code.
5. **The code is accepted by its `state`**: 256 random bits that only the owner's page shows, and that work once. The cookie is not asked for, because a cookie that a phone dropped would lose the key of an App that exists.
6. **The job takes the code, exchanges it, checks the App and saves the key** (secrets ADR 0043). Then the page says that the key is saved.
7. **There is a button only while the job is heard**, at most a minute ago, and for five hours at most. It is checked again when it is pressed, because a phone can show an old page. A code is taken for fifteen minutes more.
8. **`setup-app.sh` stays** for the day when connectors is down.

## An App whose key was lost

Making a new key ends in a file on the owner's device, which this decision wants to avoid. While nobody has installed the App, it is simpler to delete it and make it again. Once people have installed it, the settings page is the only way, because deleting it ends their access.

## Options

| Option | Verdict |
| --- | --- |
| **A. A job that waits, and a page that passes on an encrypted code (chosen)** | No computer, no stored key, and the checks run before anything is saved |
| B. connectors exchanges the code itself | It would hold the private key of an App that reads people's repositories, and need a right to write secrets |
| C. The page starts the job with the code as input | The inputs of a job in a public repository are not a place for a secret, and connectors would need a token to start jobs |
| D. Keep the script | Works, but only on a computer that is awake, with `gh` signed in |

## What can go wrong

| If this happens | Then |
| --- | --- |
| A stranger opens the page | They cannot sign in as the owner, so they see nothing |
| Somebody sends the owner a false link | The page shows only what the job sent, so no other key can be used |
| Somebody takes over connectors during that hour | They could read the code before it is encrypted, and take the key of that one App. This is the real cost. Two signs show it: the job's exchange fails, or the page still says that the App is not made after the owner made it. Then the owner deletes the App, which nobody has installed yet |
| Somebody can merge in flisk-sh/secrets | They can already reach every key there. Nothing changes |

## Consequences

- connectors gets a public address that is used a few times a year. It does not exist when `SETUP_OWNERS` in `worker/wrangler.toml` is empty.
- To see in the first real run: that GitHub's button and "Confirm access" work in a phone's browser. This was not tried.
- The first Apps are "Flisk Chat Projects" and "Flisk Ship Repositories".
