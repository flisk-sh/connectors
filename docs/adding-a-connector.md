# Adding a connector

A connector describes what a service can do, so every Flisk app and agent can use it.

```
is it a model that we run, or that uses our AI allowance?
  yes -> Inference, not here
  no  -> can it be said as "GET https://... with these fields"?
           yes -> one JSON file
           no  -> one JSON file and one adapter
```

For AI see [Adding a model](https://github.com/flisk-sh/flisk-inference/blob/main/docs/adding-a-model.md). Speech to text is AI too ([ADR 0175](adr/0175-speech-to-text-is-not-a-connector.md)).

## 1. Write down why

Add `docs/adr/<next number>-add-<name>-connector.md`: what it is for, its actions, what it may read or change, and what happens when the service is down. [0125](adr/0125-add-link-preview-connector.md) is a good example.

## 2. Describe it

Add `connectors/<name>.json`. The file name and `service` are the same word. `weather.json` is a good one to copy.

| Field | What to write |
| --- | --- |
| `kind` | `none`: no key. `platform`: Flisk's own key. `user-key`: the person pastes a key. `oauth`: the person approves on the provider's page. `local`: runs on the person's side |
| `origin` | the service's https address |
| `auth` | one of the values in `AUTH` in `validate.mjs` |
| `capabilities` | the actions |

Each action has:

- `id`, `title`, and `does`: one or two plain sentences. An agent chooses by them.
- `access`: `read`, `write` or `spend`. The last two wait for the person's yes ([ADR 0005](adr/0005-write-and-spend-need-approval.md)).
- `http`: the method and address. An `https://` address in full works without an adapter, only for a `GET` read with `kind` `none`.
- `input`: every field, with its limits.

Never put a key or a token in this file.

## 3. Write an adapter, if it needs one

Add `worker/src/adapters/<name>.js` with one exported function, `call({ action, args, fetch, ... })`. The build finds it by its name.

- Refuse an unknown action and bad input with status 400, before anything is sent.
- Use the `fetch` you are given, so a test can replace it.
- Set a time limit and a size limit on the answer.
- Do not log what the person sent.

## 4. Test it

1. Add a test in `worker/test/adapters/<name>.test.js`: a good answer, bad input, and a service that fails.
2. Add `worker/gates/<name>.gate.mjs` and its `gate:<name>` line in `worker/package.json`. The gate calls the real service, and it must be able to fail.
3. Add a row to the table of connectors in the [README](../README.md), with the number of actions. A test compares the number. Add the result of the gate to the second table.
4. Run:

```bash
(cd worker && bun install --frozen-lockfile --ignore-scripts)
node validate.mjs
node --test validate.test.mjs
cd worker && bun run test && bun run gate:<name>
cd .. && bun docs/ecosystem.mjs
```

The last command draws the picture of all connectors again and needs Graphviz.

## 5. After the merge

A connector works only after the worker is deployed. Then call it once on connectors.flisk.si and look at the answer.

## Example: another voice that reads aloud

The `voice` connector has one action, `speak`: text in, mp3 out.

- **Another voice or language from the same service:** add it to `VOICES` in `worker/src/adapters/voice.js`, and name the language in `does` in `connectors/voice.json`.
- **Another service:** keep the action `speak` and its answer, `{ mime, base64 }`, so no app has to change. Change the adapter behind it, `origin` and `note` in the JSON, and check who gets the text and what their terms allow.
- **Listen to it** in every language you add. `bun run gate:voice` checks that sound comes back, not that it sounds right.
