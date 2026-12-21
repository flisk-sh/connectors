# 0128. Outside agents sign in on connectors.flisk.si

Status: Accepted (2026-12-21). Details rule 4 of [0126](0126-who-signs-in-where.md).

## In short

![The person adds the connector in claude.ai, signs in at login.flisk.si, ticks connectors on the consent page; after that reads run at once and changes wait on account.flisk.si](0128-agents.svg)

- One connector for all of Flisk: `https://connectors.flisk.si/mcp`.
- The person ticks what the agent may use. Nothing is ticked in advance.
- Reads run at once. A change waits until the person approves it on `account.flisk.si`.
- The person can see what an agent did, and disconnect it.

## Context

claude.ai connectors sign in with OAuth. `connectors.flisk.si/mcp` takes only `fa1`, which an app's own server signs, so an outside agent has no way in. A scheduled cloud task has the same problem.

Two things are missing besides sign-in. Only `chat` may approve a waiting change today (0123), and a waiting change expires after 10 minutes (0005). And signing out of `chat` revokes every connection of that person, which would break a daily agent without telling anyone.

## Decision

### Sign-in

- OAuth 2.1: authorization code with PKCE `S256`, public clients, discovery documents, dynamic client registration. Registering stores nothing, so strangers cannot fill the database.
- `login.flisk.si` says who the person is. The consent page is ours.
- Codes go only to an allow list: Claude's callback, and `http://localhost` or `http://127.0.0.1` for apps on the person's own computer. The page shows the name that belongs to that address, never the name the app gives itself. Another agent product is a pull request here.
- Access token: one hour, for `connectors.flisk.si/mcp` only. Refresh token: 90 days, new on every use; an old one used again ends the connection, with a minute of grace for two requests at once. Only hashes are stored.

### Consent

- The person ticks connectors one by one. A connector added to Flisk later is not included until they tick it.
- The page says that answers go to the company that runs the agent.
- Connectors with other people's data, such as website visitors, say so next to the tick box.

### What an agent may do

- The same three tools as every app (0003). In `app-policy.js` it is `agent`, with scopes `read`, `write` and `spend`, never `approve` or `manage`. The person's ticks narrow it further.
- An action that returns a secret stays refused.
- Each connection has a daily limit. It starts at 500 calls.

### Approving

`account.flisk.si` gets a page of waiting changes and the scope `approve`, which changes 0123. The agent's answer carries the link. The 10 minutes of 0005 stay, so an unattended run can read and not change anything.

### Ending

- `account` lists agents, with when each was last used, and disconnects one or all. "Disconnect all" includes agents.
- Signing out of a site no longer revokes connections. This changes 0007. The person ends them in `account`.
- A connection stores the GitHub id next to the login. When that login signs in with another id, its agent connections are deleted.

### Record

One row per call: time, connection, connector, action and result code. No arguments and no answers. Kept 30 days, shown in `account`.

## Options

- **A. On `connectors.flisk.si` (recommended).** The catalog, limits, approval and vault are already there.
- **B. On `login.flisk.si`.** The usual place for OAuth. But 0001 says login issues nothing for connectors, it stores nothing today, and consent needs the catalog.
- **C. In each service.** The same security code many times, one sign-in per service, and no approval rule. This was flisk-sh/analytics#220.

## Consequences

- An agent with two connectors can carry data from one to the other. Text in a page it reads can ask it to. A read such as `link-preview` fetches an address the agent chooses, so it can send data out. Ticking few connectors is the protection. It is not a complete one.
- Signing out of `chat` on a shared computer no longer ends connections. The next person there still cannot use them without signing in.
- Free plan: every call and every session start is a Worker request out of 100,000 a day. Connector session starts alone took about 62,000 on 2026-12-16. `mcp-front` answers those for public servers; whether it can for one with sign-in has to be tested before this ships.
- A flag turns outside agents off without a deploy of anything else.
