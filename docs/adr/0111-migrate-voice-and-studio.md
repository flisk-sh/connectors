# 0111. Move voice-and-studio from chat to connectors

Status: Accepted

## Context

Paths are relative to the chat checkout (read only). Line numbers are from that checkout.

- **Edge read-aloud voice** (`src/tts.js`): opens `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` (line 15) with a hardcoded public token `TOKEN` (line 14, from msedge-tts, MIT). No user credential. `speakStream` (line 115) hedges two asks. `MAX_SPEAK = 1200` (line 13). Used by `src/index.js:31` (import), `:73-76` (`env.SPEAK || speakStream`), `:757-775` (`GET /voice`, which checks `session` and `sec-fetch-site` same-origin, then streams the mp3 to an `<audio>` tag). `msedge-tts` is in `package.json:23`.
- **Alexa skill** (`src/alexa.js`, wired at `src/index.js:36`, `:476-506`): `POST /alexa` and `GET /alexa/voice`. Secrets: `ALEXA_KEY` (query `?key=`, HMAC signing, lines 20, 56-57), `ALEXA_SKILL_ID` (line 61), `ALEXA_AVA` (`index.js:492`). Daily limit `ALEXA_PER_DAY = 300` (line 8) through `LIMIT_CACHE`. Answers come from chat's Oracle (`talkMessages`/`talkReply` in `src/voice.js`, called at `alexa.js:80-82`). Caches the mp3 in `env.VOICE_CACHE` or `caches.default` (`index.js:73`).
- **OCR** (`src/ocr.js`): pure-JS PDF text extraction (`extractPdfText`, line 136). Photo OCR uses the Workers AI binding through `src/see.js:60-75` (`ocrForFiles`). Wired in `src/loop.js:15` and `:617` (`ocrText`), `src/index.js:1011`, `web/src/App.jsx:37`, `:623-629`, and the phrase parser `parseOcrCommand` (line 6) used by `web/src/studio-commands.js:81`.
- **Upscale** (`src/upscale.js`): `parseUpscaleCommand` (line 5) only returns `{cmd:'upscale', scale}`. No consumer exists outside `test/upscale.test.js`. There is no upscale service or action behind it.
- **Studio** (`capabilities/studio.json`, lines 18 and 31 are links to studio.flisk.si): a link-only catalog entry. Runtime is an iframe in `web/src/Studio.jsx:11-17` (`STUDIO_ORIGIN`, `sendToStudio` postMessage bridge), plus `web/src/studio-commands.js:70` (`parseStudioCommand`), `web/src/Plugins.jsx:21-94`, `web/src/voice-commands.js:19-25`, `web/src/read-aloud.js` (browser `speechSynthesis`, no server call).
- **Citable** (`capabilities/citable.json:18`, `GET https://citable.flisk.si/api/check?url={url}`, auth none): reached through the `CITABLE` service binding (`wrangler.toml`), passed in at `src/index.js:1011` and into widget runs at `src/loop.js:736`, `:896`, `:962`.
- **Grow** (`capabilities/grow.json`, line 23 link, lines 25-27 `uses: citable.check`): link only, no server call from chat. `src/app-page.js:67-68` lets grow.flisk.si frame the chat embed.
- `scripts/sync-capabilities.mjs:27` builds `src/capabilities.generated.js` from `capabilities/*.json`, and `src/widgets.js:1` reads it.

Why this blocks Build and Code: every entry above is a third-party service, a secret, or a UI bridge wired into `index.js` or `loop.js`. Build and Code cannot reuse the Alexa skill, Edge voice, OCR, or Citable without importing chat's Worker.

## Decision

Five catalog entries. Kinds follow ADR 0001-0008.

| connector | kind | actions (catalog) | where the code lives |
|---|---|---|---|
| `voice` | platform | `speak` (access read, returns audio stream, `returnsSecret: false`) | `worker/src/adapters/voice-and-studio.js` (Edge socket, ssml, hedge) |
| `ocr` | platform | `read_text` (access read; `files` in, text out) | `worker/src/adapters/ocr.js` (AI binding, PDF extraction; the adapter is only for the PDF parser and the AI call). PDF limits as shipped: up to 5 files per call, each at most 700 KB, about 700 KB in all, because the call's args are capped at 1 MB (`maxArgsBytes` in `connectors/ocr.json`, the request body cap). The earlier 3 MB per-file figure was never reachable: the flat 64 KB args cap refused PDFs over about 48 KB. |
| `alexa` | platform | none. Ingress only: `POST /alexa`, `GET /alexa/voice` | `worker/src/adapters/alexa.js` |
| `citable` | none | `check` (access read, http `GET https://citable.flisk.si/api/check`) | catalog file only, no adapter |
| `studio` | none | `open_editor`, `open_pdf_tools` (access read, return `{url}`; the http line is a path only and the transport never calls it) | `worker/src/adapters/studio.js` (answers `{url}`), `connectors/studio.json`, plus `connectors/client/studio.js` |

- `grow` is not a connector. Its catalog text becomes a `studio`-style link entry under `connectors/catalog/grow.json` with kind none, and `uses: citable.check` is a gateway composition, not a call from chat.
- `upscale` is not migrated. Delete it (see steps).
- **Secrets and tokens.** No user tokens go in the vault; none of these connectors has a per-user credential. `ALEXA_KEY` and `ALEXA_SKILL_ID` are platform secrets on the connectors Worker. The Edge `TOKEN` is a public constant and moves into the adapter. The AI binding stays on the connectors Worker, not chat.
- **What stays in chat (presentation only):** rendering a card or the text answer, calling the gateway, and the `GET /voice` same-origin proxy (session and `sec-fetch-site` check, lines 757-766), because the session cookie is chat's. Chat's Oracle prompt (`src/voice.js`, `talkMessages`, `talkReply`, `transcribe`) stays in chat: it is answer generation, not a connector.
- **Phrase parsers.** Pick: move `parseOcrCommand`, `parseStudioCommand`, `parseVoiceCommand` and `isReadAloudCommand` to `connectors/client/ocr.js`, `connectors/client/studio.js`, `connectors/client/voice.js`, which every app imports. Why not the model's describe/call: these run before a send, synchronously, to route "remove the background" into the open iframe (`App.jsx:568-570`). A model round trip would add latency and cost to every keystroke, and the parse has to work when the model is down. The model still uses `describe`/`call` for the same actions.
- **Studio iframe.** The iframe bridge (`Studio.jsx` postMessage, origin check at line 24) moves to `connectors/client/studio.js`. Chat keeps one generic frame renderer that takes a connector's `open_editor` URL.

## Migration steps

Each step ships alone. Flags are environment variables on chat; "live" means production users are affected.

1. **Catalog and adapters in connectors, no chat change.** Add `connectors/catalog/{voice,ocr,alexa,citable,studio,grow}.json` and the adapters above. Port `test/voice.test.js` (the tts parts, lines 183 and 476), `test/alexa.test.js`, `test/ocr.test.js`. Ship. Nothing is live-facing yet.
2. **Voice, behind `CONNECTORS_VOICE=1` in chat.** `GET /voice` (`index.js:757-775`) calls the gateway `POST /api/call {connector:'voice', action:'speak'}` and streams the body. Live risk: the gateway must stream binary audio with the same `server-timing` header that the browser reads. Keep the local `speakStream` path as fallback until the flag has run one week.
3. **Alexa, flag `ALEXA_VIA_CONNECTORS=1`.** Copy `ALEXA_KEY` and `ALEXA_SKILL_ID` to the connectors Worker with the same values, so mp3 URLs already in Amazon's cache still verify (signature is `sign(text, key)`, `alexa.js:20-27`). Chat's `/alexa` becomes a forwarder for the old endpoint URL. **Live risk:** the Echo skill endpoint in the Amazon developer console points at chat's URL with `?key=`. Re-register the endpoint only after the forwarder has served one full day with no errors. Keep `ALEXA_PER_DAY` limit in the connectors `LIMIT_CACHE` and record the counter key `alexa-home` so the daily count does not reset.
4. **OCR, flag `OCR_VIA_CONNECTORS=1`.** `loop.js:617` calls `ocrText` through the gateway. The attached files now cross to the connectors Worker. Current behaviour already sends them to chat's Worker, so no new exposure, but check the 3 MB image cap (`see.js:8`) on both sides.
5. **Citable.** Replace the `CITABLE` service binding with a gateway call. The connectors Worker needs its own `CITABLE` binding or a direct https call, because a Worker cannot call another Worker by its public address on the same domain (Cloudflare 1033, per the comment in `wrangler.toml`). No live links change.
6. **Studio and phrase parsers to the client package.** Move `studio-commands.js`, `Studio.jsx` bridge, `voice-commands.js`, `read-aloud.js` into `connectors/client/`. Chat imports them from the package. The `STUDIO_ORIGIN` check and iframe `src` (`Studio.jsx:11`) do not change, so no users are affected.
7. **Delete upscale.** Remove `src/upscale.js` and `test/upscale.test.js`. No behaviour changes: nothing calls it.
8. **Delete the chat copies.** Only after steps 2-6 run with flags on for one week: see the list below. Remove the flag branches.

## Consequences

**Risks**
- Alexa endpoint re-registration in Amazon's console is manual and can break the Echo speaker (step 3).
- Edge TTS is an unofficial Microsoft endpoint. The public token can change, and the connectors Worker is then the only place to fix it (good), but Build and Code inherit the outage.
- The gateway needs streaming responses for `voice.speak` (step 2). If the gateway returns JSON only, the audio path cannot move.
- Chat's Oracle answer for Alexa and voice still depends on chat's model (`alexa.js:80`). The Alexa adapter therefore calls chat through a service binding for `talkMessages`/`talkReply`. Not decided here: the alternative is moving the Oracle to connectors, which is out of scope.
- `grow` framing (`app-page.js:67-68`) stays in chat; this ADR does not move it.

**Deleted from chat at the end (step 8)**
- `src/tts.js`, `src/alexa.js`, `src/ocr.js`, `src/upscale.js`
- `test/upscale.test.js`, `test/alexa.test.js`, `test/ocr.test.js`, and the tts tests in `test/voice.test.js` (lines 183 and 476)
- `capabilities/studio.json`, `capabilities/grow.json`, `capabilities/citable.json`, and their entries in `src/capabilities.generated.js` (regenerated by `scripts/sync-capabilities.mjs`)
- `web/src/Studio.jsx`, `web/src/studio-commands.js`, `web/src/sign-pdf.js`, `web/src/heic.js`, `web/src/favicons.js`, `web/src/read-aloud.js`, `web/src/voice-commands.js` (moved)
- `CITABLE` binding in `wrangler.toml`; `msedge-tts` in `package.json:23`; `ALEXA_*`, `SPEAK`, `VOICE_CACHE` env use in `src/index.js`

**Tests to add in connectors**
- Edge adapter: `ssml` escaping and locale map, `secMsGec` stable across a 300 s window, `speakStream` hedge with a fake `open` and a fake `backup` (existing `open`/`backup` injection points in `tts.js:115`).
- Alexa adapter: `intentOf` cases, `sign` round trip, `MAX_VOICE` limit, wrong skill id 403, request older than 150 s rejected.
- OCR adapter: `extractPdfText` on a flate PDF and a non-PDF, `parseOcrCommand` phrase table, 3 MB image cap.
- Catalog contract: each `connectors/catalog/*.json` validates against the schema; ``studio` has a path-only `http` line that is never invoked and the `studio.js` adapter answers `{url}`; `grow` has no `http` and no adapter; `citable` has `access: read`.
- Gateway contract: `voice.speak` returns `audio/mpeg` with the `server-timing` header.
- Chat: one test that `GET /voice` returns 403 for `sec-fetch-site: cross-site` and 401 without a session, and still does after the flag flips.

## Leftovers: alexa and grow (decided, nothing ported)

Checked against origin/main of this repo and of chat (`src/alexa.js`, `src/widgets.js` grow entry, `src/page.js` grow card, `capabilities/grow.json`). Neither gets a connector file, adapter or client parser in this change.

- **grow is not a third-party integration; skipped.** It is first-party chat UI: a widget card (`WIDGETS.grow` in `src/widgets.js`, drawn by `src/page.js`), a link to grow.flisk.si (Flisk's own product, not an outside service), and model-written text (places, email drafts that the user sends from their own mail app). Its only server call is `citable.check`, which is already the connector `connectors/citable.json`. The chat widget can call the gateway for that one action when it moves (ADR 0112 step 3). No `connectors/grow.json` is added.
- **alexa is a third-party ingress, but it does not fit the connector contract yet; skipped for now.** Amazon POSTs each Echo request to `POST /alexa?key=...`, and `GET /alexa/voice` serves the signed mp3 that Alexa plays. Three things block a connector file:
  1. The gateway only answers `POST /api/call` (ADR 0003). An inbound webhook has no action to call, and `validate.mjs` refuses a connector with no capabilities, so a `kind: platform` file with "no actions" does not validate.
  2. The answer comes from chat's Oracle (`talkMessages`, `talkReply` in `src/voice.js`, model call through chat's `ask`). The connectors Worker cannot make that call without a service binding into chat, which is not decided.
  3. Alexa must fetch an https URL that plays audio. The `voice.speak` action returns base64 JSON, so the URL route (and its signature check) would need its own HTTP route on the connectors Worker.

  Decision needed before porting (a new ADR, or an amendment to ADR 0002): either an ingress rule for connectors (a public route that is not `POST /api/call`, with platform secrets `ALEXA_KEY` and `ALEXA_SKILL_ID`), or keep `/alexa` and `/alexa/voice` in chat as the presentation layer and only move the reusable parts (`sign`, `intentOf`, `reply`, the 150 s age check) into a shared module once the ingress rule exists. Until then the chat copy stays the only live path, and ADR 0111 step 3 is on hold.
- **Effect on the table in ADR 0100 (not edited here, the coordinator owns it):** row 0111 should read "`alexa` deferred (no ingress rule in ADR 0002 yet); `grow` skipped as chat UI, its `citable.check` is the live `citable` connector."
