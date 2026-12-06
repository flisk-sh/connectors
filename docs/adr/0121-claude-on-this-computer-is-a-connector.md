# 0121. Claude on the person's own computer is a connector, a local one

Status: Accepted. Supersedes [0120](0120-claude-on-this-computer-is-not-a-connector.md). Point 5 is amended by [0122](0122-local-logins-may-run-a-coding-agent.md).

## Context

Anything a Flisk product or agent can use is a connector here: this repo is the one description of what each thing can do (README, ADR 0001, ADR 0119). ADR 0120 left Claude on the person's own computer out, because the gateway cannot reach `127.0.0.1`, cannot stream, and must never hold a Claude login. Those three facts are true, but they are about how a connector is **run**, not about whether it is a connector. A file here is a description. Nothing in it forces the gateway to call it.

Keeping it out meant the definition of an AI login (its models, its runner page, its setup line) lived only in flisk-inference, so a second login would be a second place to look. The owner's rule is that AI logins are defined in connectors or in inference, and the apps only use what is defined there.

## Decision

1. Claude on this computer is a connector, `connectors/claude-local.json`, of a new kind **`local`**. More AI logins follow the same shape: one file each.
2. A `local` connector is **run by the app on the person's side, never by the gateway**. Its capabilities say `runs: "client"`. The gateway build skips every `local` file, so it is not in the gateway catalog, cannot be called through `/mcp` or `/api/call`, and has no adapter, vault entry or token.
3. Its `origin` is a loopback address (`http://127.0.0.1:<port>`), its `auth` is `local-pairing`: a token made on the person's computer and kept in their browser. No Flisk server sees it. A `local` file holds no secret, no `oauth`, no `connect` and no `platformEnv`.
4. A `local` file may carry a `login` block: the definition of an AI login that an app shows in its model list (`id`, `provider`, `providerName`, `runner`, `setup` and `models`). **This block is the source.** flisk-inference serves the runner page and the bridge program and decides who is offered the rows; an app only uses what inference returns from this definition.
5. Access is `read` only. A local connector sends text to the person's own AI and gets text back. It spends no Flisk money and changes nothing.

## Consequences

- The catalog, the picture and the checker now describe every way a Flisk app reaches an AI. A missing login is a visible gap, as ADR 0119 intends.
- The gateway's guarantees are untouched: it still runs only gateway connectors, and `validate.mjs` still rejects a gateway connector without an https origin.
- `kind: local` is the only kind with no gateway call, so the gate for it proves the description and that the gateway does not list it; the bridge itself is tested in flisk-inference (`services/app/web/tests/ai-bridge.test.ts`).
- flisk-inference must read its login rows from a copy of this file instead of its own constant. That is a follow-up pull request there (a copy and a check, like `check-chat-copy.mjs`).
- Opening it to people other than the owners still needs Anthropic's written approval first; this ADR changes where the definition lives, not who may use it.
