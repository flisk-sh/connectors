# 0156. An app on the person's computer signs in and gets its own Flisk AI key

Status: Proposed (2026-12-25). Accepted when the owner merges the pull request that builds it. Adds one thing to tick to the sign-in of [0128](0128-outside-agents-sign-in.md) and [0153](0153-flisk-login-opens-the-browser.md). [0135](0135-inference-keeps-its-key.md) stays: model calls still use an Inference key.

## In short

- Flisk Code asks people to make a key on `inference.flisk.si` and paste it. Now they press "Sign in with Flisk".
- The browser opens the consent page we already have. They tick "Flisk AI" and press Allow.
- Flisk Code gets a key of that person's own. Nobody sees or copies it.
- Disconnecting the app on `account.flisk.si`, or signing out in the app, ends the key.

## Context

Chat recommends Flisk Code for big work (chat ADR 0023). The key is the hardest step of setting it up: another site, another sign-in, a secret to copy.

What exists on 2026-12-25: apps on `127.0.0.1` sign in here with PKCE and a code to compare (0153). Inference makes and revokes a person's keys for the platform with a signed call (0132). This connects the two.

## Decision

1. **Asking.** The app sends `connectors=flisk-ai` to `/agent/authorize`. The page offers Flisk AI only when it is asked for by name, and only to an app on the person's own computer. Claude and other companies' agents never get it.
2. **Consent.** Its own line on the page, not ticked in advance. It says that the app gets a key and uses Flisk AI as the person, inside their limits.
3. **The key.** `POST /agent/token` asks Inference for a key in the person's name (`key_create`, reason `person`) and returns it once, as `flisk_ai_key`. Renewing a token never returns or makes one. If Inference makes no key, the connection is ended and the app hears why.
4. **What is stored here.** Only the key's id, on the connection. The key passes through once.
5. **Ending.** Whatever ends the connection (the person on `account`, sign-out in the app, a code or refresh token used twice) revokes the key. If Inference does not answer, it is tried again once an hour.
6. **The name.** In the person's list on Inference the key is called "App on your computer (signed in)". We cannot tell which app it is (0131), so we do not say.

## Options

- **A. Here, with a key made by Inference (chosen).** One sign-in page and one place to disconnect. Inference changes by one line. Limits and usage work as they do now.
- **B. A sign-in on `inference.flisk.si` that sends the key back.** Fewer repositories, but a second OAuth server, which 0126 rules out.
- **C. Inference accepts the access token of this service.** No long-lived key, but every model call would have to ask here, and the app would have to renew each hour. Worth another look if keys leak.
- **D. Use the guest address of Inference, with no sign-in.** Nothing to do for the person, but it is text only and 400 requests a day are for everybody together.

## Consequences

- The key does not expire, like a key made by hand. It works until the connection ends or the person revokes it on Inference. The refresh token ends after 90 days without use; the key does not.
- Any program on the person's computer can open this page, as 0131 already says. The person has to tick and press Allow, and the page shows the code of the app that asked.
- Any program running as the person can read the key file of Flisk Code, as today.
- Each sign-in uses one of the 10 keys a person can have. Flisk Code ends its old connection when it signs in again.
- More people will use the shared daily allowance of Flisk AI. This changes no limit.

## Order

1. `flisk-inference` accepts `key_create` and `key_revoke` from connectors.
2. `flisk-sh/secrets` gives Inference the public key of connectors. Until then Inference refuses the calls.
3. This service.
4. Flisk Code shows the button.
