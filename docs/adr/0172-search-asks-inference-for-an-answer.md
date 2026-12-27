# 0172. Search asks Inference to write an answer for a person

Status: Accepted (2026-12-27, by the owner, on a card: "Yes, through Inference"). Adds one call to the table of [0171](0171-search-joins-the-signed-calls.md), with the token of [0129](0129-service-tokens-are-jwt.md).

## In short

- `POST /v1/answer` of [Search's API](https://github.com/flisk-sh/search/blob/main/docs/adr/0007-search-is-an-api-with-its-own-cabinet.md) gives a written answer with its sources.
- Search finds and reads the pages. Inference writes the answer, as one of that person's own free chat requests.
- Search gets one right at Inference for this, and no other.

## Decision

| Caller | Service | May read | May do | Never |
| --- | --- | --- | --- | --- |
| search | inference | nothing | `answer`: one call of `POST /v1/chat/completions` for the person whose key of Search made the call, on the chat model | see, make or revoke a key, read usage, use another model, use the person's own AI provider |

- **The person is the one who made the key of Search.** Search keeps their GitHub id, which is what Inference counts by. The reason is always `person`.
- **It costs the person's free part:** one of their [20 free chat requests a day](https://github.com/flisk-sh/flisk-inference/blob/main/docs/adr/0006-own-account-first-and-a-little-free-model.md). A person who saved their own provider at Inference does not pay for it, because that provider is not used.
- Inference counts the use of all people together in one row for Search. It keeps no text, and nothing new about the person.
- A token works once and for 60 seconds.
- Search's key pair stays the one it has. flisk-sh/secrets gives its public half to Inference too.

## What can go wrong

| If Search is taken over | The damage is |
| --- | --- |
| For the people it names | Their free chat requests of the day can be used up |
| For everybody | The free answers of the day that all share can be used up, up to the limits that Inference has today |

Pages are written by strangers, and a page can try to give the model orders. The model gets no tools and no data of the person, so all it can do is write a wrong answer. The sources are given with it.

## Options

ICE is impact, confidence and ease, each from 1 to 10, multiplied. The scores are our judgement.

| Option | Impact | Confidence | Ease | ICE | Why |
| --- | --- | --- | --- | --- | --- |
| **A. A signed call, on the person's free part** | 6 | 6 | 6 | **216** | One person cannot use up the part of another |
| B. Search writes with its own share | 4 | 5 | 8 | 160 | No new right. Its 500 neurons a day also pay for overviews and the index, so about 10 answers a day are left for everybody |
| C. One key of Inference that belongs to Search | 6 | 5 | 7 | 210 | Quick. One key for all people means no limit for one person, and a secret that does not end by itself |

## Order of work

1. Inference accepts the call.
2. flisk-sh/secrets gives it Search's public key.
3. Search sends it.
