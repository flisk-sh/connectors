# 0175. Speech to text is not a connector

Status: Proposed (2026-12-29). The owner approved the map of voice behind it on 2026-12-29. It adds to [0111](0111-migrate-voice-and-studio.md).

## In short

- **Speech to text (you talk, it types) belongs in Inference.** It is AI.
- **Reading aloud stays here**, in the `voice` connector. Nothing in its code changes.
- **A new guide**, [Adding a connector](../adding-a-connector.md), says how to add one, with voice as the example.

```
 your voice --> text          INFERENCE   tinyasr in the browser, Whisper as backup
 text --> a voice you hear    CONNECTORS  voice.speak (Edge read-aloud)
```

## Context

Flisk wants a mic in Chat, Code, Search, Maps, Trends and other search boxes. A new tool, [tinyasr](https://github.com/dkaraush/tinyasr), recognises speech inside the browser. The question was where it goes: here, or in Inference.

This repository has one voice action, `speak`. It turns text into an mp3. Chat's own `transcribe` was left out in 0111, as part of how Chat answers.

## Decision

1. **The rule:** AI goes through Inference, everything else through a connector. Speech recognition is a model, so it goes there ([Inference ADR 0010](https://github.com/flisk-sh/flisk-inference/blob/main/docs/adr/0010-speech-to-text-runs-in-the-browser-first.md)).
2. **No `transcribe` action is added here.** A connector is a server call through the gateway. tinyasr runs on the person's device, and sending the sound to the gateway would lose the reason to use it.
3. **`voice.speak` stays as it is**, although it is made by a model at Microsoft. We only call somebody's service, with no key and none of our AI allowance.

## What we touch and what we do not

| Place | Change |
| --- | --- |
| `docs/adding-a-connector.md`, README | new guide, and a link to it |
| `connectors/voice.json`, `worker/src/adapters/voice.js` | none |
| The gateway | none. Streaming sound is still step 2 of 0111 |
| `client/` | none |

## Options

- **A. Speech to text in Inference (chosen).**
- **B. A `transcribe` action here that calls Inference.** An agent could use it. Not now: no agent has asked for it, and it is a second door to the same limit.
- **C. Move reading aloud to Inference too.** One home for all sound. Rejected: it works here, and 0111 is moving Chat to it.

## Consequences

- A person who looks for speech to text here finds this page and goes to Inference.
- "Is it AI?" can be unclear, as with reading aloud. Then ask who runs the model. If we run it, or it uses our AI allowance, it goes to Inference.
