# 0153. `flisk login` shows a code and opens the browser

Status: Accepted (2026-12-25, by the owner: option A). Not built yet. Changes [0131](0131-flisk-cli-signs-in-as-an-outside-app.md) in three places: what the person sees, computers without a browser, and signing out. The rest of 0131 stays.

## In short

- `flisk login` feels like `gh auth login`: it shows a code, the person presses Enter, and the browser opens.
- Unlike `gh`, nobody copies the code. The page shows the same code, the person compares and presses Allow, and the terminal continues by itself.
- The command is built in `flisk-cli`. The sign-in it talks to is already live in `connectors`. `login` and `account` do not change.

```
$ flisk login
Your code: WDJB-MJHT
Press Enter to open connectors.flisk.si in your browser...
Check that the page shows the same code.
Signed in as octo.
```

## Context

0131 decided how the CLI signs in, but not what the person sees, and it did not say which repository gets which part. It also says it waits for [0128](0128-outside-agents-sign-in.md). That is no longer true: outside agents have been signing in on `connectors.flisk.si` since 2026-12-22, and return addresses on `127.0.0.1` are allowed.

How `gh` works, read from its code on 2026-12-25 ([flow.go](https://github.com/cli/cli/blob/trunk/internal/authflow/flow.go), [oauth.go](https://github.com/cli/oauth/blob/main/oauth.go)):

1. It asks GitHub for a one-time code and prints "First copy your one-time code".
2. "Press Enter" opens the browser. Without a terminal it only prints the address.
3. The person enters the code on GitHub's page. Meanwhile `gh` keeps asking GitHub whether it is done.

This is the device flow (RFC 8628). It was made for devices without a browser, such as a TV. Its known weakness: an attacker starts a sign-in, sends the code to somebody, and gets their access when they enter it. [RFC 10027](https://www.rfc-editor.org/rfc/rfc10027.html), section 5, says such flows should not be used when the program and the browser are on the same device.

## Where each part is built

| Repository | Its part | Why not the whole thing |
| --- | --- | --- |
| **`flisk-cli`** | The commands `flisk login` and `flisk logout`, opening the browser, waiting for the answer, keeping the tokens | It runs on the person's computer, so it cannot decide who gets access |
| **`connectors`** | The sign-in, the consent page and the tokens. Live today; the small changes are below | It is a server. It cannot open a browser or keep a token on the person's computer |
| **`login`** | Nothing new. It says who the person is, as for every site | It proves people and issues nothing for connectors (0126, 0140). Tokens here would need a second consent page, a second list and a second way to end them |
| **`account`** | Nothing new. It already lists what is connected, ends it, and approves waiting changes | It is a page with no database. It asks `login` and `connectors` |

## Decision

### In `flisk-cli`

1. `flisk login` listens on `http://127.0.0.1:<free port>`, registers that address, prints the code and waits for Enter. Then it opens the browser. The sign-in is the one of 0131: authorization code with PKCE.
2. It always prints the address too, in case the browser does not open. Without a terminal, for example when an agent runs it, it prints the address and opens nothing.
3. It takes one answer with the right `state`, and gives up after 10 minutes.
4. `flisk ship` starts the same sign-in when the person is not signed in.
5. Both commands stay in the hidden beta of `flisk ship` until that ends ([flisk-cli ADR](https://github.com/flisk-sh/flisk-cli/blob/main/docs/design/adr-flisk-ship.md)).

### In `connectors`

1. **The code.** Both sides calculate it from the PKCE challenge they already share, so there is nothing to store and no new address. The consent page shows it for every app on the person's own computer: "If the app showed a code, it must be WDJB-MJHT."
2. **Only what was asked for.** The CLI asks for `ship`, and the page then lists only Ship. It is still not ticked in advance (0128).
3. **The right words.** For an app on the person's own computer the page must not say that answers go to a company and its AI model. It says that they go to that app.
4. **Signing out.** A new `POST /agent/revoke` (RFC 7009) ends the connection. `flisk logout` needs it, and today only `account` can end one.
5. **The name.** The token answer also carries the person's login, for "Signed in as octo".

### Later: a computer without a browser

`flisk login --device`, for SSH and containers: the real device flow, where the person enters the code on another device. It is a separate pull request after the first version works, with codes that live 10 minutes, work once, and have a limit on wrong tries. It is never chosen automatically. CI is still not covered.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Show a code to compare, open the browser, continue by itself (chosen)** | Looks like `gh`, with nothing to copy. A code sent to a stranger is useless. Uses the sign-in that is live | Does not work over SSH until `--device` is built |
| **B. Exactly like `gh`: the person enters the code** | Familiar. One flow for every computer | The weakness above, for everybody. More to build: a page for the code, stored codes, limits, and the CLI asking again and again, which costs Worker requests |
| **C. 0131 as it is: open the browser with no code** | Least work | The person cannot tell which program the page belongs to |

## Consequences

- The code protects against a mix-up, such as another program opening a sign-in page at the same moment. It does not stop a harmful program already running as the person. Nothing here does (0131).
- A deploy still needs its own yes on `account.flisk.si`. Signing in does not replace it.
- Order: the `connectors` changes first, then `flisk login` and `flisk logout`, then `flisk ship` finishing in the terminal, then `--device`.
