# 0171. Search joins the signed calls: Platform, Ship and Search

Status: Accepted (2026-12-27, by the owner, on a card: "Yes, all of it"). Adds a service to the table of [0132](0132-platform-acts-for-a-person.md), with the token of [0129](0129-service-tokens-are-jwt.md).

## In short

- Search gets accounts, keys and sites ([its ADR 0007](https://github.com/flisk-sh/search/blob/main/docs/adr/0007-search-is-an-api-with-its-own-cabinet.md) and [0008](https://github.com/flisk-sh/search/blob/main/docs/adr/0008-sites-people-add-are-indexed.md)).
- Three calls between services become possible: Platform to Search, Ship to Search, and Search to Ship. This page lists exactly what each may do.
- Agents keep the `web-search` connector as it is. Actions for a person's own sites come later, with their own decision.

## Decision

| Caller | Service | May read | May do | Never |
| --- | --- | --- | --- | --- |
| platform | search | names of the person's keys, their use, their sites and the state of the pages | make a key, revoke a key, add a site, ask to read a page again, each after a press | read a key again after it was made, remove a site, prove a site |
| ship | search | nothing | `app_live` and `app_gone`, for apps that Ship runs | touch a site that is not an app on Ship, or a key |
| search | ship | `app_list`: the id, address and state of the apps whose owner included them | nothing | read the owner, the repository, logs or names of secrets |

- The rules of 0132 hold for Platform's row: a press is the yes, the sign-in is fresh, and the service decides who owns what.
- `app_live` is sent for the owner of the app, with their GitHub id. The reason is `person`, because the person deployed. `app_gone` can also have the reason `cleanup`, when a call is repeated.
- **`app_list` has no person.** It is about all included apps at once. It is signed as Search itself, with the login `flisk-search` and no GitHub id, as Learn does for practice (0151). Ship accepts that login for this one action only.
- Search accepts from Ship only addresses under `app.flisk.si` and `flisk.sh`. So Ship's key cannot claim somebody's own website.
- Keys are made and replaced by flisk-sh/secrets: Search gets a key pair, and the public keys of Platform and Ship. Ship gets Search's.

## What can go wrong

| If this is taken over | The damage is |
| --- | --- |
| Platform | A key of Search in anybody's name, which can use up that person's 200 calls a day. It opens nothing else |
| Ship | Pages of apps on Ship appear in the results or leave them |
| Search | A list of the included apps, which are findable anyway |

## Options

ICE is impact, confidence and ease, each from 1 to 10, multiplied. The scores are our judgement.

| Option | Impact | Confidence | Ease | ICE | Why |
| --- | --- | --- | --- | --- | --- |
| **A. Signed calls with this list** | 7 | 6 | 6 | **252** | The way Ship, Inference, Analytics and Fleet work already |
| B. Ship and Platform use an ordinary key of Search | 6 | 5 | 7 | 210 | Quick. A key that can act for everybody and does not end is what 0127 removed |
| C. A public list of the apps on Ship | 5 | 4 | 8 | 160 | No trust needed. Everybody could read who deploys what |

## The connector

`web-search` goes on using `/api/search`, which needs no key. When `/v1/contents` works, its `read` action can use that, and the rules for reading a stranger's page are then in one place.

By [0119](0119-every-flisk-service-has-a-connector.md) a new API needs a connector or a reason. The reason for now: nobody has asked for agents that add sites, and `add a site` would be a write that waits for a yes.

## Order of work

1. flisk-sh/secrets: Search as a caller and as a service.
2. Search accepts Ship, then Ship sends.
3. Ship accepts `app_list`.
4. Search accepts Platform, then the screen in Platform.
