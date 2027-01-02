# 0174. An ethics gate for everything that comes in

Status: Accepted (2026-12-28, by the owner, on a card: "Accept: trusted first, unknown lower").

It changes four pages: Search's [0010](https://github.com/flisk-sh/search/blob/main/docs/adr/0010-what-search-leaves-out.md), Videos' [0026](https://github.com/flisk-sh/videos/blob/main/docs/adr/0026-the-wider-search-asks-only-places-we-trust.md), Ranker's [0007](https://github.com/flisk-sh/ranker/blob/main/docs/adr/0007-other-sites-read-a-checked-catalog.md), and GEL's [0032](https://github.com/flisk-sh/gel/blob/main/docs/adr/0032-approved-contributor-pull-requests-merge-by-themselves.md) for pull requests from outside.

## In short

- **[P0]** Everything that comes into Flisk from outside passes one gate first: search results, videos, games, products, MCP servers, pull requests, forms and the sources of AI answers.
- **[P0]** The gate gives one of three answers: `trusted`, `unknown` or `blocked`. Each door decides what an answer does there (the table in part 3).
- **[P1]** The list behind it is in one place, a new connector named `ethics`. Each site and GEL use the same list and the same check.

![Decided](0174-proposed.svg)

## Context

Parts of this exist already, each in its own repository. Counted on 2026-12-28:

| Door | What it has today | What is missing |
| --- | --- | --- |
| Search | `src/blocked.js`, for all web results, the API and MCP | The list is empty. Nothing says which sites are good |
| Videos | `src/trusted.js`: 8 PeerTube servers and 5 collections of the Internet Archive. `src/quality.js`: weak titles and a blocked list | The strictest of all, but only Videos can use it |
| Ranker | `src/gate.json` and `src/gate.js`: 1,508 of 2,743 projects are `recommended`, 1,235 are only `listed`, none is blocked | Its lookup, which Search asks, does not say which of the two a project is |
| Games, MCP list | A person reviews each pull request | No written rule about whom or what we trust |
| Pull requests from outside | GEL checks the code. A named person has to approve | Nothing asks whether the change is good for us at all. Green checks look like a yes |

Something that is blocked at one door still comes in through the others.

![Today](0174-now.svg)

## Decision

### 1. Three answers

| Answer | Means | Who decides |
| --- | --- | --- |
| `trusted` | On the list, or from a place on the list | A person. For code projects in search results, Ranker's rules too |
| `unknown` | Nobody looked, or a rule speaks against it | Nobody has to: this is the answer for everything new |
| `blocked` | Must not come in | A person only |

- A rule or a word never blocks. It can only keep something `unknown`. Ranker works this way already.
- Something that a person installs or connects, such as an MCP server, becomes `trusted` only by a person, whatever the rules say.

### 2. Two questions

1. **Who is it from?** The list knows places: a domain, a PeerTube server, an Archive collection, a GitHub account or project.
2. **Is it good enough?** Simple signs that keep something `unknown`: a repository under 14 days old, no licence, no description, a weak title, stars that do not fit. Each door may add its own signs, as Videos does.

For a pull request from outside the signs are:

- it adds a link or a listing for a product of its own author;
- it changes or removes things that its description does not name;
- the same text was sent to several repositories.

### 3. What each door does with the answer

| Door | `trusted` | `unknown` | `blocked` |
| --- | --- | --- | --- |
| Search, web results | first | below the trusted ones | not shown |
| Search: pictures, videos, games | shown | not shown | not shown |
| Videos, Games, MCP list | shown | not shown | not shown |
| Ranker | recommended | in the ranking, as today, but other sites do not get it | not shown |
| **Pull request from outside** | normal review | label `hold`, on the owner's morning list, never merged by the bot | closed with one polite line, no reason |
| Forms: a product, a job, a site for the index | accepted | accepted, with the checks each form has already | refused, no reason |
| AI answers, in Search and Chat | may be used as a source | only when there is no trusted source | never read |

Forms were first going to hold what is `unknown` for a person. The owner chose on 2026-12-28 to stop only what is blocked: almost everybody new is unknown, and each of these sites would stand still until somebody looks.

`trusted` never merges a pull request. It only means that the normal review starts. The label and the morning list exist already (GEL's ADRs [0112](https://github.com/flisk-sh/gel/blob/main/docs/adr/0112-a-major-change-waits-for-the-owner.md) and [0034](https://github.com/flisk-sh/gel/blob/main/docs/adr/0034-what-waits-for-the-owner-is-one-issue.md)).

### 4. Where the parts are

- **`connectors/ethics.json`** describes the connector. It has two read actions: `rules` gives the whole list, and `check` takes up to 50 addresses and gives an answer for each. Agents and Chat use `check`.
- **`connectors.flisk.si/ethics/rules.json`** is the list for our sites and for GEL.
- **A copy is the page.** A copy is blocked when the original is, and never trusted because the original is. The check knows web.archive.org, archive.today, r.jina.ai, Google Translate, and the files of a GitHub project behind jsDelivr, Statically, GitHack and HTML Preview. Another service, or a short address that does not name the page it copies (`archive.ph/AbCd1`), is `unknown`.
- **`client/ethics.js`** is the check itself, one small function without a network call. Its source is `templates/shared/ethics/ethics.js` in flisk-sh/gel, which brings every copy up to date by itself.
- **GEL** runs the same function on every pull request from outside, in all repositories, and leaves the answer for the merge job.
- A site reads the list at most every five minutes in each Cloudflare location, and carries a copy from its last deploy.
- **When the list cannot be read,** the last copy is used. The gate never lets everything in.

### 5. Who may change the list

- One pull request here changes every door within about five minutes.
- It needs the owner's approval. The bot that merges green pull requests here must leave these alone, and that has to work before the first door uses the list.
- The list gives no reasons, because it is public. The owner can keep them in a private repository.
- **Report** on every site opens an issue here, with the address filled in.

## Options

ICE is impact, confidence and ease, each from 1 to 10, multiplied. The scores are our judgement.

**Where the check runs**

| Option | Impact | Confidence | Ease | ICE | Why |
| --- | --- | --- | --- | --- | --- |
| **A. One list here, checked at each door** | 9 | 7 | 6 | **378** | One place to change, works for sites and pull requests, no wait during a search |
| B. Only Search has the rules | 5 | 6 | 6 | 180 | Good for the web. Pull requests, forms and lists never pass through Search |
| C. Each door keeps its own | 3 | 7 | 8 | 168 | Nothing to build. The rules go on drifting apart |
| D. Every door calls the connector each time | 8 | 5 | 4 | 160 | Always up to date. All our sites share 100,000 requests a day, and when it is down every search is |
| E. An AI model judges everything | 7 | 3 | 3 | 63 | Slow, costs money, and is wrong in ways that are hard to see |

Search's ADR 0009 refused "a service that only filters". Option A respects that: the connector gives out a list, and the filter stays at each door.

**How strict web results are**

| Option | Impact | Confidence | Ease | ICE | Why |
| --- | --- | --- | --- | --- | --- |
| **1. Trusted first, unknown below, blocked gone** | 8 | 7 | 7 | **392** | Good sites win, and a rare question still finds something |
| 2. Trusted only | 8 | 4 | 6 | 192 | The cleanest. Most searches would find little until the list has thousands of sites |
| 3. Blocked gone, nothing else changes | 3 | 7 | 9 | 189 | Today's plan. It only helps after somebody reports |

## Consequences

- Good new sites and new contributors start as `unknown`, so they wait or stand lower until a person adds them.
- Somebody has to look after the list. The first one is what we have: Videos' places, Ranker's rules, our own sites, and well-known sources such as Wikipedia, official documentation and standards bodies.
- The list is public, as all our code is, so a blocked place can find its own name there.
- `trusted` means that we chose the place. It does not promise that every page there is right or safe.
- Somebody whose pull request is closed gets no reason, so they may ask or try again.

## What can go wrong

| If | Then |
| --- | --- |
| A wrong entry is merged | It is wrong at every door at once. Taking it out works as fast |
| The connector is down | The last copy is used, and new entries wait |
| A trusted site or account is sold or broken into | It stays trusted until somebody reports it. Code still needs its review |

## Order of work

Each step is a pull request of its own.

1. **[P0]** Here: the list, the check, the connector with its gate, and the rule that only the owner approves changes to the list.
2. **[P0]** GEL: pull requests from outside, in all repositories. It only reports for the first week, then it holds and closes.
3. **[P0]** Search: web results, pictures and AI answers use it, and `src/blocked.js` goes. Measured with the questions that Search has already, before and after.
4. **[P1]** The MCP list, Games, Ranker and Videos: their lists move here. Their own signs of quality stay with them.
5. **[P2]** Forms, and the other sites with a list or a search: Jobs, Chat, Websites, Compose Index, Trends.
