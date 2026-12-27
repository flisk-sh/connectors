# 0173. Read a post through the link-preview connector

Status: Accepted (2026-12-28, asked for by the owner). Adds one action to [0125](0125-add-link-preview-connector.md). The service side is link-preview [ADR 0001](https://github.com/flisk-sh/link-preview/blob/main/docs/adr/0001-a-post-becomes-a-card.md).

## In short

- `link-preview` gets a second read action, `post`: the address of one post on X or Bluesky goes in; the author, text and date come out.
- With it, chat or an agent that is given a link to a post can read what it says.

## Decision

- `post` calls `GET https://link-preview.flisk.si/api/post?url=...` over the `LINK_PREVIEW` binding that is already there. No adapter, key, grant or approval.
- It reads one public post that somebody names. It does not search, list a person's posts or write anything.
- The text was written by a stranger. The gateway marks it as untrusted, like every answer of this connector.

## Options

| Option | Why, or why not |
| --- | --- |
| **An action on `link-preview`** | Same service, same rules, nothing new to deploy or connect |
| A connector named `x` | Suggests a person's own X account, with sign-in and posting. That would be another decision |
| Each site calls link-preview by itself | Grow does, through its own binding, because it is a Flisk site and not an agent. Agents go through here |

## Consequences

- All callers of the gateway share the service's allowance of 60 uncached posts an hour per isolate.
- Showing the post as a card inside chat is not part of this. Chat would frame the card page, or draw the facts itself.
