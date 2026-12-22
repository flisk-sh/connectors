# 0140. Sites talk to Flisk Login with OpenID Connect

Status: Accepted (2026-12-22). Needs [0137](0137-a-flisk-user.md) and [0138](0138-one-session-table.md).

## In short

- "Sign in with Flisk" becomes standard OpenID Connect, the same thing that "Sign in with Google" is.
- The person's proof no longer travels in the address of the page.
- Our own token format goes away, as `fs1` did in [0129](0129-service-tokens-are-jwt.md).

## Context

Today login sends a person back with `?flisk_token=...`: our own format, signed, valid for 60 seconds. It works, but:

- it is in the address, so it can end up in browser history and logs, and it can be used more than once inside its 60 seconds;
- it says only `login` and `id`, which are GitHub's. Users (0137), `sid` and the age of the sign-in (0138) have no place in it;
- a site outside Flisk has to write the check by hand. `docs/sso.md` in flisk-sh/account shows the code to copy.

## Decision

The authorization code flow with PKCE, and nothing more of the standard than we use:

| Address at login | What it does |
| --- | --- |
| `/.well-known/openid-configuration`, `/jwks` | Tells a library where everything is, and the public keys |
| `/authorize` | The person signs in, or is already signed in. Returns a code that works once, for 60 seconds |
| `/token` | The site's server changes the code for an ID token |

The ID token is a JWT with the standard names:

| Field | Value |
| --- | --- |
| `iss`, `aud`, `iat`, `exp`, `nonce` | As the standard says |
| `sub` | The Flisk user id |
| `sid` | This site's session (0138) |
| `auth_time` | When GitHub or Google last proved it |
| `name` | For showing |
| `github_id`, `github_login` | Only for Flisk sites that need GitHub |
| `roles` | What login knows about access to this site (0141) |

- Sites on `*.flisk.si` are known. A site outside Flisk is registered by pull request, as today, and gets only `sub` and `name`.
- An outside site gets a **different `sub`** for the same person (the standard calls it pairwise), so two companies cannot compare lists.
- `/start` and `flisk_token` stay until the last site has moved.

Service tokens (0129), app tokens (0006) and OAuth for outside agents (0128) do not change here. login proves people. connectors gives agents access.

## Options

| Option | Pros | Cons |
| --- | --- | --- |
| **A. OpenID Connect, only the parts above (chosen)** | Ready libraries for outside sites. Known attacks are already answered in the standard | One more call from server to server for each sign-in |
| **B. More fields in our own token** | Smallest change | Still our own format, still in the address |
| **C. Our redirect, with a JWT inside** | Half the work | Half the gain: the token is still in the address and can be used twice |

## Consequences

- A sign-in is one more request. Requests on normal pages do not change.
- Codes are rows in login's database, deleted when used.
- The signing key gets an id (`kid`), so flisk-sh/secrets can change it without signing anybody out. Today a new key must reach every site at the same moment.

## Decided by the owner

Option A (2026-12-22).
