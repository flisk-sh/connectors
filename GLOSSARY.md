# Glossary

Words used in this repo and its ADRs. One meaning each.

**fs1**
: The Flisk service token: how one Flisk service proves to another who is calling. It is a short note (a token) with a signature. It names the caller, the person, the action and the service it is for, and it stops working after 60 seconds. A token for a write works once. The name means "Flisk service token, version 1". The format and rules are in [ADR 0127](docs/adr/0127-service-tokens-fs1.md); the code is `worker/src/service-token.js`. It is for every Flisk service that calls another; `fleet` is the first to accept it. Not the same as `fa1`, which a Flisk app sends to the gateway ([ADR 0006](docs/adr/0006-app-tokens-fa1.md)).

**Token**
: A short signed note sent with a request. It is not a password: it is made for one call and expires.

**Signature**
: A stamp on a token that only the holder of the private key can make.

**Private key**
: The key that signs. Each caller holds its own, in its own Worker, and nowhere else. Never in a repo, a log or a URL.

**Public key**
: The key that checks a signature. It cannot sign. A service holds the public keys of its callers. It is not a secret.

**Caller list**
: A file in each service (for fleet, `src/service-callers.js`) saying which caller may do which actions, with which reasons (`why`). Anything not on the list is refused.

**`why`**
: The reason a call is allowed: `person` (a person pressed a button in the caller's own site), `approved` (a model asked and the person said yes in the gateway), or `cleanup` (no person present; only for stopping what the caller started).

**Shared secret**
: The old way: one string that caller and service both store. It works for any login and any action until someone removes it. Being replaced by fs1 ([ADR 0126](docs/adr/0126-who-signs-in-where.md)).

**Gateway**
: `connectors.flisk.si`. Every write a model asks for waits there for a person's yes.

**fleet**
: `fleet.flisk.si`: the API that starts and stops sandboxes ("pods") for agents, on the sandbox providers a person has connected. The first service to accept fs1.

**JWT**
: JSON Web Token (RFC 7519): the public standard for a short signed note. Flisk's service tokens become JWTs and `fs1` goes away ([ADR 0129](docs/adr/0129-service-tokens-are-jwt.md)).

**Service account**
: A login for a program instead of a person. Here each calling service is one, known by its name (`iss`) and its own key.
