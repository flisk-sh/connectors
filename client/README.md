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
| `web-search.js` | `parseSearchCommand(text)`, `searchWords(task)`, `mentionName(task)`, `wantsLookup(task, opts)` | `search the web for X` returns `{cmd: 'web-search', query}`. The other three decide whether a plain question should be grounded by the `lookup` action, and what name `mentions` should search for. |
| `commerce.js` | `parseCommerceCommand(text)` | `show shop products`, `list shop collections`, `open product <handle>`. Read only. Returns `{cmd, handle?}` or `null`. Its phrases are the `voice` list of `connectors/commerce.json`. |
| `ocr.js` | `parseOcrCommand(text)` | `read the text`, `ocr this pdf`, `text from this photo`. Returns `{cmd: 'ocr'}` or `null`. Runs the `ocr.read_text` action. |
| `studio.js` | `parseStudioCommand(text)` | `remove the background` (`removeBackground`), `crop to square` (`crop`, with a ratio or `null`), and OCR. Returns `{cmd, ...}` or `null`. Runs `studio.open_editor` and `ocr.read_text`. Input over 80 characters is `null`. |
| `voice.js` | `parseVoiceCommand(text)`, `isReadAloudCommand(text)` | `hey flisk ...` (the wake phrase, with a command or a task) and `read it to me`. Returns `{cmd, ...}` or `null`. Speaking runs `voice.speak`. |
| `github.js` | `parseGithubCommand(text)` | `open my pull requests`, `open pr 12`, `show issue 7 in owner/repo`, `open owner/repo#12`. Returns `{cmd, number, repo?}` or `null`. The app then calls the gateway: `github.my_pull_requests`, `github.get_pull_request`, `github.get_issue`, or `github.find_item_repo` when no repo is named. |
| `slack.js` | `parseSlackCommand(text)` | `post to slack`, `send X to slack #ops`, `search slack for X`. Returns `{cmd: 'post-message', channel, message}`, `{cmd: 'search-slack', query}` or `null`. Posting still needs approval in the gateway. |
| `notion.js` | `parseNotionCommand(text)` | `save to notion`, `save X to notion`, `search notion for X`, `create a notion page titled X`. Returns `{cmd: 'save-to-notion' \| 'search-notion' \| 'create-page', ...}` or `null`. Page creation needs approval in the gateway. |
| `google-drive.js` | `parseGdriveCommand(text)` | `open my drive`, `search drive for X`, `open drive file X`. Returns `{cmd: "open-drive"}`, `{cmd: "search-drive", query}`, `{cmd: "open-file", target}` or `null`. The app then calls `google-drive.search_files`, `open_file` or `open_drive`. |
| `lookup.js` | `wikiFor(task)`, `wikiSearchUrl(task)`, `related(title, task)`, `about(page, task)`, `keepSources(pages, task)` | The pure rules that pick which Wikipedia pages may ground an answer (ADR 0108). No network: the `web-search.lookup` action does the fetch and uses these rules. |
| `widgets.js` | `cleanWeb`, `cleanWeather`, `cleanChart`, `cleanServices`, `cleanGrow`, `cleanDayout`, `cleanWidget(raw)`, `WIDGET_KINDS`, `weatherSummary(data)`, `servicesCard(stdout)` | Input checks for the chat widgets (ADR 0112) and the text of a weather or services card. No network. `chart` has no connector. |

A parser is for a fixed command. It is not for free text: a model reads free text and calls the gateway directly.
Adding a parser means one file here, one test file next to it, and nothing in the Worker.

## Rules

- No network, no secrets, no global state. A parser takes text and returns a value.
- Input over 200 characters is refused (`null`). Loops, not backtracking regexes, so a long input costs linear time.
- Tests live next to the module (`*.test.js`) and run with `bun test ./client` from the repo root (also run by CI).

## Use it from another app (package)

The repo root is a package named `flisk-connectors`. An app can depend on it at a pinned commit:

```json
"dependencies": { "flisk-connectors": "github:flisk-sh/connectors#<commit>" }
```

Then import a parser by its path inside the repo (both forms work):

```js
import { parseWeatherCommand } from 'flisk-connectors/client/weather.js';
import { words, POLITE } from 'flisk-connectors/client/words';
```

The package ships only `client/`, `connectors/` and `ui/` (see `files` in the root `package.json`). The catalog JSON is at `flisk-connectors/connectors/<name>.json`.
