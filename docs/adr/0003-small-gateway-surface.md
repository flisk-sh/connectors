# 0003. A small fixed gateway surface instead of merged provider tools

## Context

Chat, build and code each want to use many connectors. The obvious design merges every provider's MCP tools into one long list handed to the model: `linear_create_issue`, `thor_admin_query`, `github_pulls_list`, and so on. Each app then has to load every tool schema, the list grows with every connector, and a provider that renames or adds a tool changes what the model can see without anyone reviewing it. It also gives the model one path per provider instead of one checked path.

Provider MCP servers change. Without a check, a catalog entry can point at a tool that no longer exists, and the gateway fails at run time or, worse, a tool with a similar name does something else.

## Decision

The gateway exposes exactly three operations, to every app, over HTTP and over MCP (`POST /mcp`, JSON-RPC):

- `list_connections`: which connectors the user has and their status.
- `describe {connector}`: the actions of one connector, from the catalog.
- `call {connector, action, args}`: run one action from the catalog.

No provider tool is merged into the app's own tool list. Adding a connector adds catalog rows, not tool schemas.

A nightly check (a scheduled CI job) calls each catalog `mcpTool` name on its upstream MCP server and fails when a name is gone. The check reads the upstream tool list only. It does not call a write or spend tool.

## Consequences

- Apps load three tools, regardless of how many connectors exist.
- Every provider call passes through one code path that enforces the catalog (see 0004 and 0005).
- The nightly check finds a renamed upstream tool within a day, instead of at a user's request.
- `describe` costs one extra round trip for a model that does not know an action yet. That is accepted.
- The gateway can return a result only for an action in the catalog. Anything else is 404.

Status: Accepted
