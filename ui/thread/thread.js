// The thread's data, copied from flisk-sh/code (app/web/model.js; threadRows from app/astryx/App.tsx).
// Pure: no DOM, no network. `node ui-copy.mjs` reports when a copy differs.

export const PREVIEW_MAX = 160

const ROLE_LABEL = { user: 'You', assistant: 'Assistant', tool: 'Tool' }

// Cuts text to max characters, ending with an ellipsis when it had to cut.
export function truncate(text, max = PREVIEW_MAX) {
  const s = String(text ?? '')
  if (max <= 0) return ''
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

// Messages are { role, content } from Session.messages. Consecutive tool messages fold into one steps group.
// The line claude-agent.ts says when a session starts. It is the app speaking, not the model.
const SESSION_NOTICE = /^Claude Code \S+ on this computer, [^\n]+ under your own account\.$/

// What a tool row carries beyond its line. A command with a call id and no result yet is still running.
function toolItem(m, i) {
  const text = String(m.content ?? '')
  return {
    key: `m-${i}`,
    text,
    preview: truncate(text, 120),
    ...(m.detail ? { detail: String(m.detail) } : {}),
    ...(m.call ? { call: String(m.call), running: m.detail === undefined && text.startsWith('Ran ') } : {}),
  }
}

export function transcriptRows(messages = []) {
  const rows = []
  let steps = null
  const agents = new Map()
  messages.forEach((m, i) => {
    const text = String(m.content ?? '')
    if (m.spawn) {
      const row = { kind: 'agent', key: `m-${i}`, title: text.replace(/^Agent:?\s*/, ''), status: 'running', steps: [], ...(m.detail ? { instructions: String(m.detail) } : {}) }
      agents.set(m.spawn, row)
      rows.push(row)
      steps = null
      return
    }
    // Parallel subagents report in any order: each step goes to its own row.
    const agent = m.parent ? agents.get(m.parent) : undefined
    if (agent) {
      if (m.done) Object.assign(agent, { status: m.done === 'ok' ? 'complete' : 'error', result: String(m.detail ?? '') })
      else agent.steps.push(toolItem(m, i))
      return
    }
    if (m.role === 'tool') {
      if (steps === null) {
        steps = { kind: 'steps', key: `steps-${i}`, items: [] }
        rows.push(steps)
      }
      steps.items.push(toolItem(m, i))
      return
    }
    steps = null
    rows.push({ kind: 'message', key: `m-${i}`, role: m.role, label: ROLE_LABEL[m.role] ?? String(m.role), text, ...(m.at ? { at: m.at } : {}) })
  })
  for (const r of rows) {
    if (r.role === 'assistant' && SESSION_NOTICE.test(r.text)) r.role = 'notice'
    if (r.kind === 'steps') r.label = plural(r.items.length, 'step')
  }
  return rows
}

const LINE_VERB = /^(Not done|Ran|Wrote|Updated|Explored|Edited|Read|Skill)\b:?\s*/


// One tool line, taken apart for the renderer. `failed` is true however the line is then drawn, and a call that
// never ran ("Not done: ...") keeps those words instead of a file chip.
export function toolLineView(text, fallback = 'Other') {
  const s = String(text ?? '')
  const m = s.match(LINE_VERB)
  const verb = m?.[1] ?? fallback
  const rest = s.slice(m?.[0].length ?? 0).replace(/\s*Failed$/, '')
  const writes = verb === 'Wrote' || verb === 'Updated' || verb === 'Edited'
  const stat = writes ? (rest.match(/\+\d+(?: -\d+)?$/)?.[0] ?? '') : ''
  const path = writes ? rest.slice(0, rest.length - stat.length).trim() : ''
  const files = path ? path.split(', ') : []
  const [added, removed] = stat ? stat.split(' ') : []
  return { verb, rest, files, added, removed, failed: /\sFailed$/.test(s), refused: verb === 'Not done' }
}

// Tool lines as the call list Astryx ChatToolCalls draws. A call that failed or never ran is an error row.
// Colour, cursor and title codes a program prints for a real terminal; a line redrawn with \r keeps its last state.
const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ANSI_RE = new RegExp(`${ESC}(\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}${ESC}]*(${BEL}|${ESC}\\\\)?|[@-_])`, 'g')
export const stripAnsi = (text) => String(text).replace(ANSI_RE, '').replace(/\r\n/g, '\n').replace(/^.*\r(?=.)/gm, '')

export function toolCalls(items = [], fallback = 'Other') {
  return items.map((it) => {
    const { verb, rest, files, added, removed, failed, refused } = toolLineView(it.text, fallback)
    return {
      key: it.key,
      ...(it.detail ? { data: stripAnsi(it.detail) } : {}),
      ...(it.running ? { running: true, call: it.call } : {}),
      name: verb,
      target: files.length > 0 ? files.join(', ') : rest,
      status: failed || refused ? 'error' : 'complete',
      ...(added ? { additions: Number(added.slice(1)) } : {}),
      ...(removed ? { deletions: Number(removed.slice(1)) } : {}),
      ...(refused ? { errorMessage: rest } : failed ? { errorMessage: 'Failed' } : {}),
    }
  })
}

// One plain line and nothing that could press a key: no Enter, escape, tab, line separator or text-direction mark.
export function pasteable(text) {
  return typeof text === 'string' && text.trim() !== '' && text.length <= 2000 && !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(text)
}

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

// Neighbouring calls of one kind become a group. Reading and searching are both exploring.
export function stepGroups(calls) {
  const out = []
  for (const c of calls) {
    const verb = c.name === 'Read' ? 'Explored' : c.name
    // A running command keeps a row of its own, so a folded group never hides it.
    if (out.at(-1)?.verb !== verb || c.running || out.at(-1).calls[0].running) out.push({ key: c.key, verb, calls: [] })
    out.at(-1).calls.push(c)
  }
  for (const g of out) {
    const reads = g.calls.filter((c) => c.name === 'Read').length
    const n = g.calls.length
    g.failed = g.calls.some((c) => c.status === 'error')
    g.summary =
      g.verb === 'Ran' ? plural(n, 'command')
      : g.verb === 'Wrote' || g.verb === 'Updated' ? plural(n, 'file')
      : g.verb === 'Explored' ? [reads && plural(reads, 'file'), n - reads && `${n - reads} ${n - reads === 1 ? 'search' : 'searches'}`].filter(Boolean).join(', ')
      : plural(n, 'step')
  }
  return out
}

// A turn is: what the person asked, the work, and the last answer. `work` folds; the rest stays in view.
export function turns(rows) {
  const out = []
  for (const row of rows) {
    if (row.role === 'user' || out.length === 0) out.push({ key: row.key, ask: row.role === 'user' ? row : null, work: [], answer: [] })
    if (row.role !== 'user') out.at(-1).work.push(row)
  }
  for (const t of out) {
    while (t.work.length && t.work.at(-1).role === 'assistant') t.answer.unshift(t.work.pop())
    const end = t.answer.at(-1)?.at
    if (t.ask?.at && end) t.ms = end - t.ask.at
  }
  return out
}

// Neighbouring tool groups become one call list, and subagents started together one card.
export function threadRows(rows) {
  const out = []
  for (const row of rows) {
    if (row.kind === 'agent') {
      if (out.at(-1)?.kind === 'agents') out.at(-1).agents.push(row)
      else out.push({ kind: 'agents', key: row.key, agents: [row] })
    } else if (row.kind !== 'group') out.push(row)
    else {
      const calls = toolCalls(row.items, row.verb)
      if (out.at(-1)?.kind === 'tools') out.at(-1).calls.push(...calls)
      else out.push({ kind: 'tools', key: row.key, calls })
    }
  }
  return out
}
