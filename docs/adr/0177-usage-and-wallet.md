# 0177. Usage says what was used, and Wallet keeps the money

Status: Accepted (2026-12-30, by Kate). Nothing here is built yet, except the first Usage screen in Platform. One question is open, at the end. It builds on [0129](0129-service-tokens-are-jwt.md), [0132](0132-platform-acts-for-a-person.md), [0136](0136-download-and-delete-my-data.md), [0151](0151-one-project-a-practice-account-and-switching.md) and [0176](0176-a-team-can-own-things.md).

## In short

- **Flisk Usage** answers "what did I use, and what is it worth?". A lost report is a small error.
- **Flisk Wallet** answers "how much Flisk money do I have?". It is exact, or it refuses.
- They are two services because of that difference. Products work without Usage. Nothing is paid without Wallet.
- Platform shows both. There is no new site for a person to learn.

### Now

![Now: Inference, Chat, Search, Fleet and Code each count for themselves, and Host records nothing](0177-now.svg)

### Proposed

![Proposed: products report amounts to Usage and hold money at Wallet; Platform shows both; Account downloads and deletes; Connectors lets an agent read](0177-proposed.svg)

## Context

Read in the code on 2026-12-30:

| Product | What it counts today | What is missing |
| --- | --- | --- |
| Inference | Requests and tokens per key and day | The model. Without it the tokens have no price |
| Chat | Messages, voice and pictures per day, against a limit | Tokens per person. The cost goes only to Traces |
| Search | Calls per key and day, for 31 days | A price |
| Fleet | Each computer: provider, size, price per hour, start and stop | An end time when the provider stops it and Fleet does not see it |
| Ship | Nothing of its own. Its computers are in Fleet's list | Which project a computer was for |
| Code | Tokens per model and day, in a file on the person's computer | A way to send it, and a yes from the person |
| Connectors | Calls per agent | Nothing is needed first |
| Host | Nothing | Everything |

Flisk has no budget for other companies' bills. Computers run on the person's own provider account, and the free AI has a daily share for each service ([.github ADR 0012](https://github.com/flisk-sh/.github/blob/main/docs/adr/0012-each-service-has-a-share-of-the-free-ai.md)).

## Decision

### 1. Three kinds of cost, never added together

| Who pays | Example | On the screen | Comes off the $100 |
| --- | --- | --- | --- |
| **Flisk** | An answer in Chat, a Search call | What it is worth | Yes, once Wallet is live |
| **Your account** | A computer at your provider, your own AI key | An estimate from list prices | Never |
| **Your plan** | A Claude subscription in Code | Tokens only | Never |

### 2. What a report says

| Field | Rule |
| --- | --- |
| `id` | Made by the product. The same id twice counts once |
| `person` | The GitHub number, and the `usr_` id when services have it (0137). Empty when Flisk uses something for itself, such as Gardener |
| `team`, `project` | Optional pointers (0176, 0151). They never give a right to anything |
| `at`, `meter`, `amount` | Such as `tokens_in`, `tokens_out`, `calls`, `computer_seconds` |
| `model` or `provider` | Needed when the price depends on it |
| `pays` | `flisk`, `own_account` or `plan` |
| `how` | `reported`, `estimated` or `at_most` |

- **Never in it:** a question, an answer, a file name, an address or a key.
- **A product sends amounts, not money.** Usage and Wallet read one price list, a reviewed file. Fleet is the exception: it sends the provider's price per hour, because it knows it.
- **A computer is counted once.** Fleet reports it. Ship only tells Fleet the project.
- Usage keeps totals per day, not each report. It keeps report ids for two days, to see a repeat.
- Field names follow [FOCUS](https://focus.finops.org/), the open standard for cloud bills, in the export.

### 3. How the services talk

| From | To | How | Why |
| --- | --- | --- | --- |
| A product | Usage | A Cloudflare binding that names the product, as Traces has (0149) | It is a record of the product's own work, not an act for a person. No key is needed. A product can write only its own rows |
| A product | Wallet | A signed call (0129) for one person and one action: `hold`, `take`, `release` | It changes what a person has |
| Platform | Usage, Wallet | Signed reads: `usage_read`, `wallet_read` | As its other screens (0132) |
| Account | Usage, Wallet | `/person-data` (0136) | Download and delete |
| Connectors | Usage | Signed read, `why: approved` | "What did I use this week?" from an agent |
| Code | Usage | The person's own Flisk sign-in, only after they turn it on | It is a program on their computer |

Usage and Wallet have no pages of their own at first, so **Login does not change**. When teams get usage, both services ask Login for a person's teams, and are added to its caller list.

### 4. Money

![One AI answer: Chat asks Wallet to hold the most it can cost, the model answers, Wallet takes what was used and gives back the rest](0177-spend.svg)

- **$100 once for each GitHub account**, made the first time the person opens Platform. Not for each team, or a person could make teams to get more.
- It is not cash. It cannot be paid out, given to somebody else or used for another company's bill. The screen says "Flisk money".
- Flisk Business gives $0 and stays free.
- **The daily limits stay.** The $100 does not make the free AI bigger, so it cannot cost Flisk more than today. A person who has money and meets the daily limit is told that it is the day's limit.
- Wallet writes a line for each change and never edits one. The balance is the sum of the lines. Amounts are whole millionths of a dollar, never decimals.
- When Wallet does not answer, what needs Flisk money does not run. What is free without it goes on.
- **Practice costs nothing** (0151). Wallet's caller list has no `practice` action, so it refuses a practice token, and products do not report practice.

### 5. Where the data is

- One Durable Object with SQLite for each person, in each service. The account has no D1 database left. A Durable Object does one thing at a time, so two answers cannot spend the same money.
- Both services answer Account's download and delete. After a deletion Wallet keeps one thing: a keyed hash of the GitHub number for 12 months, so that deleting and coming back does not give another $100. Account shows this under "what stays, and why".
- Usage keeps days for 13 months, so that a month can be compared with the year before.

## What each repository changes

| Repository | Change | When |
| --- | --- | --- |
| **platform** | The Usage screen from numbers that exist; later it reads Usage, and gets the Wallet screen | First |
| **usage** (new) | The service, its price list, API, OpenAPI and MCP | Second |
| **inference** | Keep the model with the tokens; report | Second |
| **chat, search** | Report; later hold and take | Second |
| **fleet, ship** | Fleet reports each computer when it ends; Ship passes the project | Third |
| **secrets** | Deploy tokens for both Workers; keys for Platform, Account and Connectors to call them, and for products to call Wallet | With each step |
| **account** | Two more services in the list for download and delete | Before either service keeps a row |
| **connectors** | A Usage connector, read only | After Usage is live |
| **code** | A switch "Send my usage to Flisk", off at first | Third |
| **host** | Count requests and tokens. It has nothing today | Third |
| **wallet** (new) | The service, the $100, hold, take, release | After Usage has two weeks of numbers |
| **login** | Nothing now. Later: Usage and Wallet may ask for teams | With teams |
| **translate, voto, helpdock, gardener, bot** | Report as Flisk's own use, with no person | Later |
| **learn** | Rows for usage and spending in "Compare clouds" | Later |
| **flisk.si, .github** | Privacy page; the words Usage, Wallet and Flisk money in the glossary | With the first service |
| **analytics, business, founder, traces, jobs** | Nothing. They are free, with their own limits | |
| **Lists and content sites** (Ranker, Games, Videos, Maps and others) | Nothing. Nobody signs in to use something that costs | |

## Options

| Option | Verdict |
| --- | --- |
| **A. Two services (proposed)** | Counting can fail softly and money cannot. Each stays small |
| B. One service for both | One place to look, but a fault in counting could stop paid answers |
| C. Only a screen in Platform that asks each product | Good as the first step, and it is being built. It cannot price Inference, has no history of its own, and is as slow as the slowest product |
| D. Use Traces | It keeps errors and calls for Flisk, not for a person, and has no download or delete for them |
| E. A ready product, such as OpenMeter or Lago | Needs a server and a database that is always on. Flisk has no budget for one |

## Risks

- **Wrong prices.** A list price changes and our file does not. The screen says "estimate", and each day keeps the price it was counted with.
- **Many accounts for more money.** The daily limits hold for everybody together, so the damage is a used-up day, as today.
- **One more request for each answer.** Reports and holds count toward the shared free requests a day. Measure on Search before Chat joins.
- **A new picture of a person.** Usage knows when somebody works. Only the person sees it. An admin sees a team's totals, not who did what, until that is decided.

## Decided by Kate (2026-12-30)

1. Everyone in Flisk Platform gets $100 of Flisk money, only for Flisk's own services.
2. The $100 does not end.
3. Spending it costs Cloudflare's own list price, with nothing added.

**Still open, before Wallet is built:** may Wallet keep the hash for 12 months after a deletion? Proposed: yes.
