// @ts-nocheck
// The thread's work, at three levels (ZCode's shape on Astryx Collapsible): "Worked for 3m", then
// "Wrote 3 files", then each call with the command and what it printed.
import { useEffect, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { CodeBlock } from '@astryxdesign/core/CodeBlock'
import { Collapsible } from '@astryxdesign/core/Collapsible'
import { Icon } from '@astryxdesign/core/Icon'
import { Spinner } from '@astryxdesign/core/Spinner'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { StatusDot } from '@astryxdesign/core/StatusDot'
import { Text } from '@astryxdesign/core/Text'
import { CheckCircleIcon } from '@heroicons/react/24/outline'
import { duration, pasteable, stepGroups, toolCalls } from './thread.js'

const SHORT = 8
const link = (label, onClick) => <Button label={label} variant="ghost" size="sm" onClick={onClick} />
const Line = ({ verb, text, call }) => (
  <span className="fl-line">
    <b>{verb}</b>
    <span className="fl-line-text">{text}</span>
    {call?.additions > 0 && <span className="fl-pos">+{call.additions}</span>}
    {call?.deletions > 0 && <span className="fl-neg">-{call.deletions}</span>}
    {call?.status === 'error' && <span className="fl-neg">{call.name === 'Not done' ? '' : 'Failed'}</span>}
  </span>
)

function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

// No timer here: the server sends no start time for a command, and the Working line below counts the turn.
const RunningLine = ({ call }) => (
  <span className="fl-line">
    <Spinner size="sm" label="Running" isLabelHidden />
    <b>Running</b>
    <span className="fl-line-text">{call.target}</span>
  </span>
)

// One terminal block for the thread and the Terminal panel: folder and state above "$ command" and what it printed.
export function Terminal({ command, output, state, folder, children }) {
  const [all, setAll] = useState(false)
  const lines = output ? output.split('\n') : []
  const exit = /(?:^|\n)(exit \d+|timed out)$/.exec(output ?? '')?.[1]
  const body = lines.length ? (all ? lines : lines.slice(-SHORT)).join('\n') : state === 'Running' ? 'No result yet.' : 'No output.'
  return (
    <VStack gap={1} hAlign="stretch" className="fl-termblock">
      <CodeBlock className="fl-term" title={[folder, exit ?? state].filter(Boolean).join(' · ')} code={`$ ${command}\n${body}`} hasCopyButton isWrapped maxHeight={352} size="sm" width="100%" />
      <HStack gap={1} className="fl-term-actions">
        {lines.length > SHORT && link(all ? 'Show less' : `Show all ${lines.length} lines`, () => setAll(!all))}
        {children}
      </HStack>
    </VStack>
  )
}

const Plain = ({ text }) => <CodeBlock code={text} hasCopyButton isWrapped maxHeight={352} size="sm" width="100%" />

// What one call opens to. A changed file offers the task's diff of it, loaded only when asked.
function Box({ call, live, folder, onOpen, onPaste, diffOf }) {
  const [diff, setDiff] = useState(false)
  if (call.name === 'Ran') {
    return (
      <Terminal command={call.target} output={call.data} folder={folder} state={call.running ? (live ? 'Running' : 'No result') : call.status === 'error' ? 'Failed' : 'Done'}>
        {link('Copy command', () => navigator.clipboard.writeText(call.target))}
        {link('Open in Terminal', () => onOpen('terminal', call.key))}
        {onPaste && pasteable(call.target) && link('Paste into terminal', () => onPaste(call.target))}
      </Terminal>
    )
  }
  const changed = call.name === 'Wrote' || call.name === 'Updated'
  const path = call.target.split(', ')[0]
  const view = changed ? diffOf?.(path) : null
  return (
    <VStack gap={1} hAlign="stretch" className="fl-termblock">
      <Plain text={call.data ? `${call.target}\n${call.data}` : call.target} />
      <HStack gap={1} className="fl-term-actions">
        {view && link(diff ? 'Hide changes' : 'Show changes', () => setDiff(!diff))}
        {changed && link('Open in Files', () => onOpen('files', path))}
      </HStack>
      {diff && view && <><Text type="supporting" color="secondary">Everything this task changed in {path}.</Text>{view}</>}
    </VStack>
  )
}

// `live` is true only in the turn that is working now: an old command without a result is not running.
// The key holds the status, so a command that fails while its row is on screen opens.
const Call = ({ call, ...on }) => (
  <div data-call={call.key}>
    <Collapsible key={call.status} className="fl-step" defaultIsOpen={call.status === 'error' && call.name === 'Ran'} trigger={on.live && call.running ? <RunningLine call={call} /> : <Line verb={call.name === 'Not done' ? 'Not run' : call.name} text={call.target} call={call} />}>
      <Box call={call} {...on} />
    </Collapsible>
  </div>
)

// One call stays one row; neighbours of a kind fold under one row with a count. A group holding a failure is open.
export const Calls = ({ calls, ...on }) =>
  stepGroups(calls).map((g) =>
    g.calls.length === 1 ? (
      <Call key={g.key} call={g.calls[0]} {...on} />
    ) : (
      <Collapsible key={`${g.key}-${g.failed}`} className="fl-step" defaultIsOpen={g.failed} trigger={<Line verb={g.verb} text={g.summary} call={g.failed ? { status: 'error' } : undefined} />}>
        <div className="fl-nest">{g.calls.map((c) => <Call key={c.key} call={c} {...on} />)}</div>
      </Collapsible>
    ),
  )

// Opens every folded row around a call, then scrolls to it ("Show in thread").
export function reveal(key) {
  const el = document.querySelector(`.fl-main [data-call="${key}"]:not(.fl-preview *)`)
  for (let up = el?.parentElement; up; up = up.parentElement) {
    const trigger = up.querySelector(':scope > [aria-expanded="false"]')
    if (trigger && !trigger.contains(el)) trigger.click()
  }
  setTimeout(() => el?.scrollIntoView({ block: 'center' }), 50)
}

// Subagents started side by side: one card with how many, how many still run, and a mark for each.
export const agentCalls = (a) => toolCalls(a.steps)

export function Agents({ agents, ...on }) {
  const running = agents.filter((a) => a.status === 'running').length
  const list = agents.map((a) => {
    const now = a.status === 'running' && a.steps.length ? ` · ${a.steps.at(-1).preview}` : ` · ${a.steps.length} ${a.steps.length === 1 ? 'step' : 'steps'}`
    const failed = a.status === 'error' || agentCalls(a).some((c) => c.status === 'error')
    return (
      <div key={a.key} data-call={a.key}>
      <Collapsible key={String(failed)} className="fl-step" defaultIsOpen={failed} trigger={<Line verb="Agent" text={`${a.title}${now}`} call={a.status === 'error' ? { status: 'error' } : undefined} />}>
        <div className="fl-nest">
          <Calls calls={agentCalls(a)} {...on} />
          {a.result && <Plain text={a.result} />}
          <HStack>{link('Open in panel', () => on.onOpen('agent', a.key))}</HStack>
        </div>
      </Collapsible>
      </div>
    )
  })
  if (agents.length === 1) return list
  return (
    <Card variant="muted" padding={3} width="100%" className="fl-agents">
      <Collapsible defaultIsOpen={running > 0 || agents.some((a) => a.status === 'error' || agentCalls(a).some((c) => c.status === 'error'))} trigger={
        <span className="fl-line">
          <b>{agents.length} parallel agents</b>
          <span className="fl-line-text">{running ? `${running} running` : 'finished'}</span>
          <span className="fl-dots">{agents.map((a) => <StatusDot key={a.key} variant={a.status === 'error' ? 'error' : a.status === 'running' ? 'neutral' : 'accent'} isPulsing={a.status === 'running'} label={`${a.title}: ${a.status}`} />)}</span>
        </span>
      }>
        {list}
      </Collapsible>
    </Card>
  )
}

// A finished turn folds its steps under how long it took. The newest turn starts open.
export const Turn = ({ ms, isLast, children }) => (
  <Collapsible className="fl-turn" defaultIsOpen={isLast} trigger={<span>{ms ? `Worked for ${duration(ms)}` : 'Steps'}</span>}>
    <VStack gap={3} hAlign="stretch">{children}</VStack>
  </Collapsible>
)

export function Working({ since, step }) {
  const now = useNow()
  return (
    <span className="fl-line fl-working">
      <Spinner size="sm" label="Working" isLabelHidden />
      <span className="fl-line-text">{step || 'Working'}</span>
      {since && <span>{duration(now - since)}</span>}
    </span>
  )
}

// The plan, from Claude's to-do list. The first open step spins while the task works.
export function Checklist({ items, busy }) {
  const current = busy ? items.findIndex((i) => !i.done) : -1
  return (
    <ul className="fl-todo">
      {items.map((i, n) => (
        <li key={i.id} className={i.done ? 'is-done' : n === current ? 'is-now' : ''}>
          {i.done ? <Icon icon={CheckCircleIcon} size="sm" label="Done" /> : n === current ? <Spinner size="sm" label="In progress" isLabelHidden /> : <i role="img" aria-label="Not started" />}
          <span>{i.label}</span>
        </li>
      ))}
    </ul>
  )
}
