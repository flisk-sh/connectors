# 0122. A local AI login may run a coding agent

Status: Accepted. Amends [0121](0121-claude-on-this-computer-is-a-connector.md) point 5.

## Context

ADR 0121 made Claude on the person's own computer a connector and said a local connector is read only. The owner wants Flisk Code to do real coding with their own Claude Code login: read and edit files and run commands, with Code's approval cards in front. That changes things on the computer, so it is a write.

## Decision

1. A local capability may be `access: "write"` only when it says `uses: "agent"` and the file has an `agent` block. `spend` stays refused. Every other local capability stays read only.
2. The `agent` block holds `protocol`, `minVersion` and `signIn`, and nothing else. `signIn` is shown to the person and never run by the app. The models stay in `login.models`, the one list.
3. The file does **not** hold a command line, environment or tool classes. The adapter for the protocol, in the app that runs it, owns them. `validate.mjs` refuses `command`, `args`, `argv`, `env`, `keepEnv`, `tools` and `modes` anywhere in a local file. A change to this file therefore cannot widen what the agent may do.
4. A runner of a `write` capability must run the unmodified program with the person's own login, hold every file change and every command at its own approval step, ask the person there unless they have turned on a mode that approves by itself (amended 2026-12-06, flisk-sh/code ADR-126: confirmed once per launch, never saved), change and run nothing when that step cannot run, never use a mode or flag that skips permissions, and never read the program's credentials. It is for the owner of the computer only and off until the owner turns it on. The checker cannot prove any of this: the runner's own tests must.
5. The chat bridge stays plain chat. Its pairing token must never reach a coding agent.

## Consequences

- A new login with a known protocol is one file. A new protocol also needs one adapter in the app that runs it.
- A program with no way to ask a person about each call must not be declared with an `agent` block.
- The gateway is unchanged: it still skips every `local` file.
- Until flisk-sh/code ships its adapter, the `code` capability is a description that nothing runs.
- Opening it to people other than the owner still needs Anthropic's written approval first.
