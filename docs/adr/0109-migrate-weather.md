# 0109. Move weather from chat to connectors

Status: Accepted

## Context

Weather lives in the chat repo in four places, each with its own copy of the logic:

- `src/weather.js`: the voice path. `asksWeather` (WORDS regex, line 3), `placeGuesses` and the SKIP list (lines 6-16), a WMO code table `CODES` (lines 19-31), a city alias table `ALIAS` (line 34), a 10-minute in-memory plus `caches.default` cache (lines 36-58), `geocode` with `count=10`, `language=uk|en` and a 100000 population floor for guessed words (lines 61-74, 105), `forecast` for `api.open-meteo.com/v1/forecast` (lines 76-77), and `weatherNote` which injects a text note into the system prompt (lines 100-116).
- `src/plugin-weather.js`: a fixed English command parser for "what's the weather in X" (lines 24-38), registered as the `weather` connector in `web/src/connector-commands.js:14,17`.
- `src/connectors.js:143-183`: `runWeather` for `POST /api/connector` (dispatch at line 482). It has its own WMO table (line 145), `geocode` with `count=1`, `forecast_days=3` (line 169), and returns Markdown text, not data. Env overrides are `WEATHER_URL` and `GEOCODING_URL` (lines 163, 170).
- `src/widgets.js:18-65` and `245-250`: the `weather` widget. A third WMO table (lines 18-29), a 7-day `weather()` (lines 35-65), run inside the Worker when the model emits `{"widget":{"kind":"weather"}}`.

Wiring: `src/index.js:35` (import), `:503` (Alexa `ask`), `:514` (`/api/answer` dep for @askflisk), `:883-885` (`/api/talk/warm`, called from `web/src/Oracle.jsx:127` and `src/page.js:1275-1276`), `:914` (`/api/talk` note). `src/answer.js:103` takes the `weather` dep. `src/voice.js:14` and `src/prompt.js:69` hold prompt text. The chat UI has `web/src/Cards.jsx:28` (the Weather card), `web/src/plus-starters.js:9` and `web/src/PlusMenu.jsx:87` (a starter chip). The catalog entry is `plugins/catalog.json:540-548`.

External service: Open-Meteo (`geocoding-api.open-meteo.com`, `api.open-meteo.com`). No key, no account, no user token, no D1 table, no OAuth. The only state is in memory and in the edge cache.

Why it blocks reuse: Build and Code cannot get weather without copying three WMO tables and the voice heuristics. The visitor's coordinates come from `request.cf` (`placeFrom`, `src/weather.js:86-90`), which only chat has.

## Decision

Connector `weather`, kind `none` (no key, no account, read only). File: `connectors/weather.json`.

Catalog actions:

| id | access | implementation | args | returns |
|---|---|---|---|---|
| `find_place` | read | adapter | `name` (<=120 chars), `minPopulation` (default 0) | `{name, country, latitude, longitude, population}` or null |
| `forecast` | read | adapter (calls `api.open-meteo.com/v1/forecast`) | `latitude`, `longitude`, `units` c or f, `days` 1-7 | `{now:{temp, feelsLike, sky, windKmh}, days:[{date, min, max, rainPct, sky}]}` |

`sky` is the WMO label, produced once in the adapter. `forecast` returns data, not Markdown. Presentation is chat's job.

`worker/src/adapters/weather.js` contains: the alias table, the Cyrillic-to-`uk` rule, the WMO label table (one copy, the union of the three current tables), the 10-minute forecast cache and 24-hour geocode cache, the `WEATHER_URL` and `GEOCODING_URL` overrides, and the population floor. It does not contain the voice heuristics (`asksWeather`, `placeGuesses`, SKIP, WORDS), which are deleted.

Secrets: none. No vault row and no platform key. Coordinates are sent as call args and are not stored beyond the cache key. The gateway must accept anonymous `fa1` tokens for kind `none`, because chat serves anonymous visitors.

Phrase parsers: pick the model calling the gateway. `parseWeatherCommand`, `asksWeather` and `placeGuesses` are deleted. Reason: the parsers are English-only (plugin-weather.js) or a hand-kept list of nine languages (weather.js:3, 6), and they break on any phrasing not in the list. The model already reads every language and can call `describe`, then `call weather.find_place`, then `call weather.forecast`. The shared client package `connectors/client/<name>.js` is not created for weather, since no non-chat app needs a parser for it. The chat PlusMenu starter (`plus-starters.js:9`) stays as a plain prefilled prompt.

What stays in chat (presentation only): the Weather card (`Cards.jsx:28`) rendered from the `forecast` data, the starter chip, the prompt wording in `voice.js:14` and `prompt.js:69`, and the answer text. Chat calls the gateway with its app token.

Widget: the `weather` widget entry (`widgets.js:245-250`) keeps its prompt and card id. Its `run` becomes a gateway call to `weather.find_place` then `weather.forecast`.

## Migration steps

1. Add `connectors/weather.json` and `worker/src/adapters/weather.js` in flisk-sh/connectors, with the tests in Consequences. Nothing in chat changes. No user impact.
2. Deploy the `forecast` and `find_place` actions. Add the anonymous-read path for kind `none`. No user impact.
3. In chat, add a client for the gateway behind flag `CONNECTORS_WEATHER` (default off). Run the old and new paths side by side for a week and log differences. Flag: the old path returns 3 days in English (`connectors.js:169`), the widget returns 7 days. Decide the displayed range (7) before switching, or users see a changed answer.
4. Flip the flag on. Route `/api/connector` (weather branch), the widget `run`, `/api/talk/warm`, `/api/talk` note, `/api/answer` and Alexa `ask` to the gateway. Flag: Alexa and @askflisk users see new text if the place floor changes. Keep the 100000 floor for guessed names until the model path replaces it.
5. Replace `weatherNote` injection with model tool calls in the talk path. Flag: each spoken weather question gains one or two gateway round trips. Measure voice latency against the current cached path. Keep the warm call so the gateway cache is hot when the visitor asks.
6. Delete the chat code (see Consequences), remove the flag. No OAuth redirect URIs or stored user data need re-registering or migrating, because weather has none.

## Consequences

Risks:
- The warm cache moves from `caches.default` in chat to the connectors Worker. Its memory cache is per isolate, so warm and ask may land on different isolates. Latency may regress on cold isolates.
- Open-Meteo has no SLA, and all apps now share one upstream egress through the connectors Worker. One hot app can exhaust the shared rate. Add a per-app quota for `weather` in the gateway.
- The visitor's city-level coordinates now cross into the connectors Worker. Document it in the connector's privacy note, and do not log call args for kind `none`.
- The population floor (100000 for guessed words) and the `uk` geocoding for Cyrillic input are voice-specific behavior. Port them as `find_place` args, not as hidden defaults.

Files deleted from chat at the end:
- `src/weather.js`, `src/plugin-weather.js`
- `src/connectors.js:143-183` and the `weather` branch at line 482
- `src/widgets.js:18-65` and the weather entry at `:245-250`
- `web/src/connector-commands.js:14` and the `weather` key in `PARSERS`
- `plugins/catalog.json:540-548` (replaced by the gateway's catalog listing)
- `src/index.js:35,503,514,883-885,914` (import and call sites, rewired to the gateway client)
- `src/page.js:1275-1276` (warm call in the classic page)
- Tests: `test/weather.test.js`, `test/plugin-weather.test.js`, weather cases in `test/connectors.test.js`, `test/connector-commands.test.js`, `test/widgets.test.js`

Kept in chat: `src/answer.js:103` (dep signature only), `src/lookup.js:19` and `src/search.js:182` (routing keywords, not connector code), `src/model.js:256` (ask-type label), `Cards.jsx`, `plus-starters.js`, `PlusMenu.jsx`, `voice.js`, `prompt.js` wording.

Tests to add (in flisk-sh/connectors):
- Adapter: `find_place` with aliases (Киев to Київ), Cyrillic to `uk`, population floor, and a no-match result.
- Adapter: `forecast` WMO labels for every code the three old tables covered, `units=f`, and `days` clamp.
- Cache: a second call within 10 minutes makes no upstream fetch.
- Gateway: anonymous `fa1` call to `weather.forecast` succeeds; a bad `days` value is rejected.
- Catalog: `connectors/weather.json` validates against the schema and has no secret fields.

Tests to add (in chat, during step 3-6): a grep-style test that `src/weather.js` and `src/plugin-weather.js` are gone; a parity test that the gateway client output matches the old `runWeather` output within the agreed fields.
