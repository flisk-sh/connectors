# Glossary

Words used in this repo and its ADRs. One meaning each.

## People and sites

**Person**
: A human who uses Flisk. A person can have more than one user, such as one for work and one of their own.

**User**
: The one record Flisk has for a person, with its own id (`usr_...`), kept at Flisk Login ([ADR 0137](docs/adr/0137-a-flisk-user.md)). Everything a service stores belongs to a user or, once 0176 is built, to a team. _Avoid_: account (that is the page), member

**Team**
: Users who share things. A team can own a thing, as a user can. Its id starts with `team_`. Proposed in [ADR 0176](docs/adr/0176-a-team-can-own-things.md); this word and member, admin and Team page are in the [shared glossary](https://github.com/flisk-sh/.github/blob/main/docs/GLOSSARY.md), which wins over this file.

**Identity**
: One way to sign in to a user: a GitHub account or a Google account, known by that provider's own id and never by name or email. A user has at most one of each.

**Flisk Login**
: `login.flisk.si` (repo `flisk-sh/login`): the door. It proves who a person is, with GitHub or Google, and sends them back to the site they came from. It keeps users, identities, sessions and access, and no provider token. No site asks for a password or runs a sign-in of its own ([ADR 0126](docs/adr/0126-who-signs-in-where.md)). Not for one service calling another: that is a service token. _Avoid_: Flisk Account, auth service

**Flisk Account**
: `account.flisk.si` (repo `flisk-sh/account`): the page about you. It shows who you are at Flisk, where you are signed in, and what is connected. It keeps no database: it asks Flisk Login and the vault. _Avoid_: login, profile

**Flisk Platform**
: `platform.flisk.si` (repo `flisk-sh/platform`): the page about your work. It shows your projects and the services they use, and is where a person connects their own website to every Flisk service. _Avoid_: console, dashboard

**Session**
: One browser in which a user is signed in, as one row at Flisk Login ([ADR 0138](docs/adr/0138-one-session-table.md)). Each site opened from it has a session of its own that can be ended alone.

**Switch account**
: To change which user a site's session belongs to, from the users signed in at Flisk Login in this browser ([ADR 0139](docs/adr/0139-switch-between-users.md)). It joins nothing and moves nothing. _Avoid_: link accounts, merge accounts

**Access**
: What a user may open: a row at Flisk Login with a site and a role ([ADR 0141](docs/adr/0141-who-may-do-what.md)). Whether a thing is theirs is decided by the service that has it. _Avoid_: permission list

**Connection**
: A person's permission for Flisk to use another service, such as Linear, for them. Kept in the vault, shown on Flisk Account. _Avoid_: integration, login

## Service calls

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
