# @flisk-sh/connectors-client

Phrase parsers that come with connectors.flisk.si. A parser turns a plain-text command into the input for one
gateway call. It does not call the network: the app does, through the gateway (`POST /api/call` or `POST /mcp`).

Chat and any other app use the same parser, so a phrase means the same thing in Build, Code and chat.

## Use it

The package is in this repo at `client/`. An app in another repo installs it from this repo (a git dependency, or a
copy of `client/` in its own tree), then imports one module per connector:

```js
import { parseWeatherCommand } from '@flisk-sh/connectors-client/weather';
import { words, POLITE } from '@flisk-sh/connectors-client/words';

const cmd = parseWeatherCommand("what's the weather in Bled?");
// {cmd: 'forecast', place: 'Bled'}
// then: POST https://connectors.flisk.si/api/call with the app token,
//   {connector: 'weather', action: 'find_place', args: {name: cmd.place}}
//   and {connector: 'weather', action: 'forecast', args: {latitude, longitude}}
```

Package exports: `./*` maps to `./*.js`. So `.../weather` is `weather.js` and `.../words` is `words.js`.

## What is here

| File | Exports | Used for |
| --- | --- | --- |
| `words.js` | `POLITE`, `words(raw)` | Splits a command on whitespace and drops a leading polite phrase ("please", "can you", "could you", "tell me"). |
| `weather.js` | `parseWeatherCommand(text)` | `what's the weather in X`, `weather for X`, `forecast at X`. Returns `{cmd: 'forecast', place}` or `null`. |
| `github.js` | `parseGithubCommand(text)` | `open my pull requests`, `open pr 12`, `show issue 7 in owner/repo`, `open owner/repo#12`. Returns `{cmd, number, repo?}` or `null`. The app then calls the gateway: `github.my_pull_requests`, `github.get_pull_request`, `github.get_issue`, or `github.find_item_repo` when no repo is named. |

A parser is for a fixed command. It is not for free text: a model reads free text and calls the gateway directly.
Adding a parser means one file here, one test file next to it, and nothing in the Worker.

## Rules

- No network, no secrets, no global state. A parser takes text and returns a value.
- Input over 200 characters is refused (`null`). Loops, not backtracking regexes, so a long input costs linear time.
- Tests live next to the module (`*.test.js`) and run with `bun test ./client` from the repo root (also run by CI).
