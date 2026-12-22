# Glossary

Words used in this repo and its ADRs. One meaning each.

**fs1**
: The old Flisk service token format, removed. Flisk services now call each other with standard JWTs ([ADR 0129](docs/adr/0129-service-tokens-are-jwt.md)); the code is `worker/src/service-jwt.js`. `fs1` survives only in names: the signing key `FS1_KEY_<time>` and the public keys `FS1_PUB_<CALLER>_<time>`. History: [ADR 0127](docs/adr/0127-service-tokens-fs1.md). Not the same as `fa1`, which a Flisk app sends to the gateway ([ADR 0006](docs/adr/0006-app-tokens-fa1.md)).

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
: The old way: one string that caller and service both store. It works for any login and any action until someone removes it. Replaced by service JWTs; connectors no longer holds one ([ADR 0126](docs/adr/0126-who-signs-in-where.md)).

**Gateway**
: `connectors.flisk.si`. Every write a model asks for waits there for a person's yes.

**fleet**
: `fleet.flisk.si`: the API that starts and stops sandboxes ("pods") for agents, on the sandbox providers a person has connected. The first service to accept service JWTs.

**JWT**
: JSON Web Token (RFC 7519): the public standard for a short signed note. Flisk's service tokens are JWTs; the old `fs1` format is gone ([ADR 0129](docs/adr/0129-service-tokens-are-jwt.md)).

**Service account**
: A login for a program instead of a person. Here each calling service is one, known by its name (`iss`) and its own key.
