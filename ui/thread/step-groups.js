// Transcript step grouping (backlog 3). Pure: no DOM access, and the input rows are never mutated.
// Consecutive tool steps collapse into one group per category: Explored, Ran, Wrote, Updated.
// Unknown or missing tool names go to Other. They are never dropped.
import { plural, truncate } from './thread.js'

export const GROUP_ORDER = ['explored', 'ran', 'wrote', 'updated', 'other']
export const VERB = { explored: 'Explored', ran: 'Ran', wrote: 'Wrote', updated: 'Updated', other: 'Other' }

// A Map, not a plain object, so names such as "constructor" never hit Object.prototype.
const CATEGORY = new Map([
  ['read_file', 'explored'],
  ['list_dir', 'explored'],
  ['search', 'explored'],
  ['git_read', 'explored'],
  ['run_command', 'ran'],
  ['write_file', 'wrote'],
  ['edit_file', 'updated'],
])

export function categoryOf(tool) {
  return CATEGORY.get(tool) ?? 'other'
}

// The tool name lives on `tool` (or `name`). Anything that is not a non-empty string counts as unknown.
function toolOf(step) {
  const name = step.tool ?? step.name
  return typeof name === 'string' && name.length > 0 ? name : ''
}

// Returns the tool steps a row carries, or null when the row is not a tool step at all.
function stepsOf(row) {
  if (row.kind === 'steps') return Array.isArray(row.items) ? row.items : []
  if (row.kind === 'message' && row.role === 'tool') return [row]
  return null
}

function buildGroup(draft) {
  const counts = new Map()
  for (const step of draft.steps) {
    const tool = toolOf(step) || 'unknown'
    counts.set(tool, (counts.get(tool) ?? 0) + 1)
  }
  const tools = [...counts.keys()].sort((a, b) => a.localeCompare(b))
  const count = draft.steps.length
  return {
    kind: 'group',
    key: draft.key,
    category: draft.category,
    verb: VERB[draft.category],
    count,
    label: `${VERB[draft.category]}: ${plural(count, 'step')}`,
    detail: tools.map((t) => `${t} ×${counts.get(t)}`).join(', '),
    counts: tools.map((tool) => ({ tool, count: counts.get(tool) })),
    items: draft.steps.map((s) => ({
      key: s.key ?? '',
      text: String(s.text ?? ''),
      preview: s.preview ?? truncate(s.text ?? '', 120),
      ...(s.detail ? { detail: s.detail } : {}),
      ...(s.call ? { call: s.call, running: s.running } : {}),
    })),
  }
}

// Rows are transcriptRows() output (message rows and steps rows). Message rows pass through by reference.
// A group breaks at any non-tool row and whenever the category changes. Empty input gives [].
export function groupSteps(rows = []) {
  const out = []
  let open = null
  for (const row of rows) {
    const steps = stepsOf(row)
    if (steps === null) {
      open = null
      out.push({ row })
      continue
    }
    for (const step of steps) {
      const category = categoryOf(toolOf(step))
      if (open === null || open.category !== category) {
        open = { key: `group-${out.length}`, category, steps: [] }
        out.push({ draft: open })
      }
      open.steps.push(step)
    }
  }
  return out.map((entry) => (entry.draft ? buildGroup(entry.draft) : entry.row))
}
