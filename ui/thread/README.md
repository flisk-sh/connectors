# Thread UI

The work part of an agent chat: what was asked, the steps the agent took, and its answer. It is copied from
Flisk Code so other apps show a thread the same way. It uses Astryx components and the CSS classes in `thread.css`.

## What is here

| File | What it is |
| --- | --- |
| `Steps.tsx` | `Calls`: one row per tool call; neighbours of a kind fold under one row with a count. A row opens to the command and its output. |
| | `Agents`: subagents. One is a row; several started together are one card with a mark for each. `agentCalls(agent)` gives an agent's calls. |
| | `Turn`: folds a finished turn's steps under "Worked for 3m 1s". |
| | `Working`: a spinner, the current step and a timer. |
| | `Checklist`: the plan. Items are `{id, label, done}`. |
| `thread.js` | `transcriptRows(messages)`, `turns(rows)`, `threadRows(rows)`, `toolCalls(items)`, `toolLineView(text)`, `stepGroups(calls)`, `duration(ms)`, `pasteable(text)`, `truncate`, `plural`. Pure functions. |
| | `Terminal`: a command and its output under a folder and state title. `reveal(key)` opens the rows around a call inside `.fl-main` and scrolls to it. |
| `SkillPicker.tsx` | `SkillMenu`: wraps your message box; the `/word` at the caret filters the skills. |
| `ModelPicker.tsx` | `ModelPicker`: a button that opens a searchable model list with a provider rail. |
| `pickers.css` | The styles for the two pickers. |
| `step-groups.js` | `groupSteps(rows)`: groups neighbouring tool steps by kind (explored, ran, wrote, updated, other). |
| `thread.css` | The styles for these components and for the two message bubbles (`fl-user-bubble`, `fl-assistant-text`). |
| `copy.mjs` | The list of what is copied, used by `ui-copy.mjs`. Apps do not need it. |

The pickers fetch and save nothing: see [Pickers](#pickers).

The components do not include the message list, the bubbles, the composer or approvals. Your app draws those.
`Checklist` is styled by the `.fl-todo` rules.

## Use it in another app

Depend on this repo at a pinned commit and install the peers: `react` 19, `@astryxdesign/core` 0.7.17 or later,
and `@heroicons/react`. Your bundler must compile TSX from a dependency.

```json
"dependencies": { "flisk-connectors": "github:flisk-sh/connectors#<commit>" }
```

Include `flisk-connectors/ui/thread/thread.css` after the Astryx CSS, inside an Astryx `Theme`. Nothing sets an
inline style from these files, so they work with a strict CSP (Astryx itself is your app's own check).

```tsx
import { transcriptRows, turns, threadRows } from 'flisk-connectors/ui/thread/thread.js'
import { groupSteps } from 'flisk-connectors/ui/thread/step-groups.js'
import { Agents, Calls, Turn } from 'flisk-connectors/ui/thread/Steps.tsx'

const on = { onOpen: (panel, id) => {}, onPaste: undefined }
const work = (rows, live) => threadRows(rows).map((row) =>
  row.kind === 'agents' ? <Agents key={row.key} agents={row.agents} {...on} live={live} />
  : row.kind === 'tools' ? <div key={row.key}><Calls calls={row.calls} {...on} live={live} /></div>
  : <YourMessage key={row.key} row={row} />)

turns(groupSteps(transcriptRows(messages))).map((turn, i, all) => (
  <Fragment key={turn.key}>
    {turn.ask && <YourMessage row={turn.ask} />}
    <Turn ms={turn.ms} isLast={i === all.length - 1}>{work(turn.work, false)}</Turn>
    {turn.answer.map((row) => <YourMessage key={row.key} row={row} />)}
  </Fragment>
))
```

`onOpen(panel, id)` is called with `'terminal'` and a step key, `'files'` and a file name, or `'agent'` and an agent
key. The buttons are always shown, so pass a function. `onPaste(command)` is optional; without it there is no
"Paste into terminal" button. Pass `live` only for the turn that is working now.

`Calls` also takes `folder` (shown over a command) and `diffOf(path)`, which returns what "Show changes" draws.

## Pickers

Include `pickers.css` too. Data comes in as props and each action is yours.

```tsx
<SkillMenu skills={skills} failed={failed} onOpen={loadSkills} value={draft} forced={open} setForced={setOpen}>
  <YourComposer />
</SkillMenu>

<ModelPicker rows={rows} value={currentId} logos={logos} onChoose={(row) => select(row)} onOpen={loadModels} onAddProvider={openSettings} />
```

- `skills`: `{name, description, source?}`, or `null` while loading. `value` is the draft text. The message box inside
  must be a `contenteditable`. `emptyText` replaces "No skills.".
- `rows`: `{id, label, group, provider, providerName, kind, company, providerCompany?, meta?, shortLabel?, search?}`.
  `kind` is `local`, `use`, `key` (marked as opening elsewhere) or `settings`.
- Optional: `label` (shown when `value` matches no row), `notice`, `emptyNotice`, `localNote`, and `logos`, a map from
  company to `{viewBox, d, evenOdd?, line?}`.

## Messages

`transcriptRows` takes `{role, content, at?, detail?, call?, spawn?, parent?, done?}`. A tool message's `content` is
one line such as `Ran bun test`, `Wrote a.ts +4`, `Read a.ts` or `Not done: ...`, with ` Failed` at the end when it
failed. `detail` is the command output. `spawn` starts a subagent, `parent` puts a step under it, and `done` ends it.

## Keeping the copy honest

Flisk Code still has its own copy. From the repo root:

```sh
CODE_DIR=../code node ui-copy.mjs
bun test ./ui
```

`ui-copy.mjs` reports a file, function or CSS rule that differs.
The two pickers take props where Flisk Code loads its own data, so only their CSS is compared. CI does not run it.
