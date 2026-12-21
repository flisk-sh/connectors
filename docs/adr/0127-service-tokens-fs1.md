# 0127. Service tokens ("fs1"): how one Flisk service calls another

Status: Accepted (2026-12-21). Details rule 3 of [0126](0126-who-signs-in-where.md). The token format and the check are replaced by standard JWTs in [0129](0129-service-tokens-are-jwt.md); where this text says `fs1`, read "the service token".

## In short

![The caller signs an fs1 token with its private key; fleet checks it with the caller's public key and its caller list, then runs the action](0127-fs1.svg)

- Each caller has its own key pair. It signs; the service checks with the public key.
- A token is for one service, one person and one action, and lasts 60 seconds.
- Each service keeps a list: which caller, which actions.
- Keys are made and replaced by `flisk-sh/secrets`, never by hand.
- It is for every Flisk service. `fleet` is only the first one to accept it.

## Which services this is for

![Before: connectors, chat, ship, learn and bot send fleet a shared secret that works for any person and action and never expires; for any other service there is no rule](0127-before.svg)

![After: every Flisk service that calls another signs with its own private key, and the called service checks it with a public key and its own caller list; code, run-my-agents and FliskOS run on the person's computer and hold no service key](0127-after.svg)

`fleet` is `fleet.flisk.si`: the API that starts and stops sandboxes ("pods") for agents, on the sandbox providers a person has connected. It comes first because its shared secrets can act as any person: five callers, so five secrets.

Checked in the code on 2026-12-22, for the services people ask about:

| Service | Calls another Flisk service today? | With this ADR |
|---|---|---|
| connectors, chat, ship, learn, bot | Yes, `fleet`, with a shared secret each | Sign with `fs1`, one service at a time |
| chat, account | Yes, the gateway, with `fa1` | No change: rule 2 of 0126 |
| chat, learn, bot, founder, grow | Yes, `inference.flisk.si` for model answers, with an inference key (`INFERENCE_KEY`) | No change: the exception for model calls in 0115 |
| host (`host.flisk.si`) | No. The person copies a host's address into fleet | Signs with `fs1` if it ever calls a Flisk service |
| code, run-my-agents, FliskOS | They run on the person's computer. Their sites only serve pages | Never hold an `fs1` key: anyone could copy it out of the app. They act with the person's own sign-in or key |
| Any new service | - | `fs1` from the first day. No shared secret |

A service that starts accepting `fs1` adds its own caller list, by pull request.

## Context

`fleet` trusts five callers: connectors, chat, ship, learn and bot. Each sends a shared secret and `x-on-behalf-of: <login>`. Each secret works until someone removes it, for any login and every action, including connecting provider keys. Fleet itself has to store all of them.

## Decision

### The token

```
token   = "fs1." + b64url(JSON payload) + "." + b64url(Ed25519 signature over "fs1." + b64url(JSON payload))
payload = {"iss": "<caller>", "kid": "<key id>", "aud": "<service origin>", "login": "<github login>",
           "action": "<action id>", "why": "person"|"approved"|"cleanup",
           "iat": <unix seconds>, "exp": <at most 60 seconds after iat>, "jti": "<random id>"}
```

It travels only in `Authorization: Service <token>`. Never in a URL, never logged. A request with an `Origin` header is refused, as in 0006.

### The caller list

Each service keeps one file, changed by pull request:

| Field | Meaning |
|---|---|
| `iss` | the caller |
| `actions` | what it may do. Anything else is refused |
| `why` | which reasons it may give |
| `logins` | optional: the only logins it may act for |

For fleet: connectors gets the actions in its catalog file. ship and learn get the pod actions they use and connecting a provider key. bot gets pod actions, for its one login only. The public keys are not in the file. `flisk-sh/secrets` sets them in the service's Worker, so a check costs no request and works when `connectors.flisk.si` is down.

### Why the call is allowed

- `person`: the person started this in the caller's own site, such as Deploy in ship and the commands that deploy runs.
- `approved`: a model asked, and the person approved it in the gateway (0005). The gateway also uses it for reads, which need no approval.
- `cleanup`: no person is present. Only for stopping what the caller started itself, such as the hourly job that stops due computers and ship's 30-minute stop.

`bot` runs commands that a model chose, on computers of one fixed login. By 0126 those belong in the gateway, where each would wait for a yes. It stays a direct caller as a **named exception**, limited to that login.

The service logs `iss`, `login`, `action`, `why` and `jti`, so a call can be traced to its caller. It takes `why` on the caller's word. The list limits the damage of a wrong one.

### The keys

- `flisk-sh/secrets` makes each key pair. It sets the private key in the caller's Worker and the public key in the Worker of each service it calls. The details are in that repo, ADR 0033.
- **Replacing a key:** the services get the new public key, a test call proves it works, the caller gets the new private key, and a day later the old one goes. Two keys are valid in between, so no call fails.
- **A leaked key:** its public key is removed from the services. That locks the caller out within minutes, without a deploy.

Corrected on 2026-12-21: this section first said the public keys come by pull request. The rotator's GitHub App may not push code, and giving it that right would make the App that writes every secret much more powerful.

### The check

The signing and checking code is one small file here, tested here. Services in other repos get it through a sync script with a CI check that fails when a copy differs. Nobody pastes it by hand.

## Options

- **A. Ed25519, one key pair per caller (recommended).** A leak at the called service forges nothing. The signature scheme is the one `login.flisk.si` already uses.
- **B. HMAC like `fa1`.** Simpler. But the service would hold a secret that can forge its callers, and a caller of three services would need three secrets.
- **C. Cloudflare service bindings only.** Nothing to leak, but a binding says neither which person nor which action, and it reaches only Workers on the same account.
- **D. Keep the shared secrets.** No work, and all the problems above.

## Consequences

- A stolen token works for at most 60 seconds, for one person and one action. In that time it can be used again. A service whose action is not safe to repeat, such as starting a paid computer, refuses a `jti` it has seen.
- A compromised caller can still act for any login on its own actions. That is less than today, not nothing. Only `logins` limits it further.
- Every caller has to change. Until the last one has, fleet accepts both, and the old secrets stay a risk.
