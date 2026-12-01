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
| `linear.js` | `parseLinearCommand(text)` | `my issues`, `open ENG-12`, `close ENG-12`, `assign ENG-12 to me`, `create a linear issue in ENG for ...`. Returns an intent such as `{cmd: 'create-issue', title, team}` or `null`. Writes still need approval in the gateway. |
| `maps.js` | `parseMapsCommand(text)`, `formatDirections(d)`, `dayoutClean(input)`, `INTERESTS` | `directions from A to B [by bike]`, `find place X`, `show X on the map`. `formatDirections` thins a long `maps.directions` answer to its steps that matter. `dayoutClean` makes a model's day-out input safe for `maps.day_out`. |
| `commerce.js` | `parseCommerceCommand(text)` | `show shop products`, `list shop collections`, `open product <handle>`. Read only. Returns `{cmd, handle?}` or `null`. Its phrases are the `voice` list of `connectors/commerce.json`. |

A parser is for a fixed command. It is not for free text: a model reads free text and calls the gateway directly.
Adding a parser means one file here, one test file next to it, and nothing in the Worker.

## Rules

- No network, no secrets, no global state. A parser takes text and returns a value.
- Input over 200 characters is refused (`null`). Loops, not backtracking regexes, so a long input costs linear time.
- Tests live next to the module (`*.test.js`) and run with `bun test ./client` from the repo root (also run by CI).
