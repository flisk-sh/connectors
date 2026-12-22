# 0129. Service tokens are standard JWTs, not our own format

Status: Accepted (2026-12-22). Replaces "The token" and "The check" in [0127](0127-service-tokens-fs1.md). The rest of 0127 stays.

## In short

![Before: ship and fleet use fs1, a format only Flisk knows, with our own code. After: they use a JWT, a format everyone knows, with the jose library](0129-jwt.svg)

- `fs1` is a JWT in all but name: the same fields and the same kind of signature, in our own format with our own code.
- We switch to the real thing. The rules do not change: one key per service, one person, one action, 60 seconds.
- It ties us to no company. JWT is a public standard (RFC 7519), like JSON. `jose` is an MIT library with no dependencies, and another JWT library can replace it.

## Context

0127 compared key pairs, HMAC, service bindings and shared secrets. It never compared its own format with a JWT. The owner asked why we were inventing one.

Others solve the same problem with JWTs:

- **Google:** a service account signs its own short JWT with its private key ([AIP-4111](https://google.aip.dev/auth/4111)).
- **RFC 8693** has a claim for "this program acts for that person": `act`.
- **IETF Transaction Tokens** (a draft) carry a person between internal services in a short-lived JWT.

Only ship signs with `fs1` today, so changing now is cheap.

## Decision

| Meaning | `fs1` today | JWT |
|---|---|---|
| Which service signed it | `iss` | `iss`, the same |
| The person | `login` | `sub` |
| The service acts for that person | not said | `act: {"sub": "ship"}` |
| For which service | `aud` | `aud`, the same |
| The one action | `action` | `scope` |
| Person, approved or cleanup | `why` | `why`, our own claim |
| The person's GitHub id, when the caller knows it ([0136](0136-download-and-delete-my-data.md)) | not said | `sub_id` ([RFC 9493](https://www.rfc-editor.org/rfc/rfc9493)): `{"format": "iss_sub", "iss": "https://github.com", "sub": "<id>"}` |
| Times, id, key | `iat`, `exp`, `jti`, `kid` | the same; `kid` moves to the header |

- The header says `alg: EdDSA` and `typ: flisk-service+jwt`. The service accepts only these two values, so no other JWT passes as a service token.
- `jose` signs and checks. Our shared file keeps only what is ours: the caller list, the action of each route and the names of the keys.
- It travels as `Authorization: Bearer <token>`.
- The keys and how `flisk-sh/secrets` replaces them do not change.

Tried on 2026-12-22 with `jose` 6.3.1 and keys in the form the rotator stores: a good token passed. A token for another service, an expired one, a changed one and one without a signature were refused.

## Options

- **A. JWT with `jose` (chosen).** Known format, tested library, any language can read it. It adds one dependency to each service, about 23 KB.
- **B. Keep `fs1`.** It works and needs no dependency. But we alone would find and fix its security bugs, and every new person has to learn it.
- **C. JWT with our own code.** No dependency, but the risky part stays ours.
- **D. SPIFFE/SPIRE, as Uber uses.** Made for thousands of servers. It needs servers of its own, which we do not have.

## Order of work

1. The shared file here, with tests.
2. fleet accepts the JWT next to `fs1` and the shared secrets, and the rotator's test call uses it.
3. ship changes from `fs1`. learn, bot, chat and connectors go straight from the shared secret to the JWT.
4. `fs1` and the shared secrets are removed.

## Consequences

- learn, bot, chat and connectors change once, not twice.
- For a short time fleet accepts three kinds of proof.
- A library can have bugs too. Its updates must be taken.
- `fa1` and the `login.flisk.si` token are also our own formats. They work and are not changed here.
