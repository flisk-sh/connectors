import { describe, expect, test } from 'bun:test'
import { GROUP_ORDER, VERB, categoryOf, groupSteps } from './step-groups.js'

const step = (tool, text = 'x') => ({ key: `k-${text}`, text, preview: text, tool })
const stepsRow = (...items) => ({ kind: 'steps', key: 'steps-0', label: '', items })
const msg = (role, text = 'hi') => ({ kind: 'message', key: `m-${text}`, role, label: role, text })

describe('categoryOf and constants', () => {
  test('maps the known tools to their categories', () => {
    expect(categoryOf('read_file')).toBe('explored')
    expect(categoryOf('list_dir')).toBe('explored')
    expect(categoryOf('search')).toBe('explored')
    expect(categoryOf('git_read')).toBe('explored')
    expect(categoryOf('run_command')).toBe('ran')
    expect(categoryOf('write_file')).toBe('wrote')
    expect(categoryOf('edit_file')).toBe('updated')
  })

  test('verb order is fixed and every category has a verb', () => {
    expect(GROUP_ORDER).toEqual(['explored', 'ran', 'wrote', 'updated', 'other'])
    expect(GROUP_ORDER.map((c) => VERB[c])).toEqual(['Explored', 'Ran', 'Wrote', 'Updated', 'Other'])
  })
})

describe('groupSteps: grouping and boundaries', () => {
  test('collapses consecutive steps of one category into one group with counts', () => {
    const [g] = groupSteps([stepsRow(step('read_file', 'a'), step('list_dir', 'b'), step('read_file', 'c'))])
    expect(g).toMatchObject({
      kind: 'group',
      category: 'explored',
      verb: 'Explored',
      count: 3,
      label: 'Explored: 3 steps',
      detail: 'list_dir ×1, read_file ×2',
    })
    expect(g.counts).toEqual([
      { tool: 'list_dir', count: 1 },
      { tool: 'read_file', count: 2 },
    ])
    expect(g.items.map((i) => i.text)).toEqual(['a', 'b', 'c'])
  })

  test('a change of category starts a new group', () => {
    const rows = groupSteps([stepsRow(step('read_file'), step('run_command'), step('write_file'), step('edit_file'))])
    expect(rows.map((r) => r.category)).toEqual(['explored', 'ran', 'wrote', 'updated'])
    expect(rows.map((r) => r.label)).toEqual(['Explored: 1 step', 'Ran: 1 step', 'Wrote: 1 step', 'Updated: 1 step'])
  })

  test('a message row breaks the run, so equal categories on each side stay separate', () => {
    const rows = groupSteps([
      { kind: 'message', key: 'm-1', role: 'tool', label: 'Tool', text: 'one', tool: 'read_file' },
      msg('assistant', 'mid'),
      { kind: 'message', key: 'm-3', role: 'tool', label: 'Tool', text: 'two', tool: 'read_file' },
    ])
    expect(rows.map((r) => r.kind)).toEqual(['group', 'message', 'group'])
    expect(rows[1]).toMatchObject({ role: 'assistant', text: 'mid' })
  })

  test('steps rows that are adjacent in the input merge into one run', () => {
    const rows = groupSteps([stepsRow(step('search')), stepsRow(step('git_read'))])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ category: 'explored', count: 2 })
  })

  test('message rows pass through unchanged by reference', () => {
    const m = msg('user', 'hello')
    const rows = groupSteps([m, stepsRow(step('run_command')), msg('user', 'bye')])
    expect(rows[0]).toBe(m)
    expect(rows[2]).toEqual(msg('user', 'bye'))
  })

  test('a tool message row with a name is grouped like a steps item', () => {
    const rows = groupSteps([{ kind: 'message', key: 'm-1', role: 'tool', label: 'Tool', text: 'out', tool: 'write_file' }])
    expect(rows[0]).toMatchObject({ category: 'wrote', count: 1 })
  })
})

describe('groupSteps: unknown and missing tool names', () => {
  test('unknown tool names go to Other and are never dropped', () => {
    const [g] = groupSteps([stepsRow(step('mystery_tool'), step('mystery_tool'), step('other_tool'))])
    expect(g).toMatchObject({ category: 'other', verb: 'Other', count: 3 })
    expect(g.detail).toBe('mystery_tool ×2, other_tool ×1')
  })

  test('unknown tools do not merge with known categories', () => {
    const rows = groupSteps([stepsRow(step('read_file'), step('nope'), step('read_file'))])
    expect(rows.map((r) => r.category)).toEqual(['explored', 'other', 'explored'])
  })

  test('missing, empty and non-string names count as unknown', () => {
    const [g] = groupSteps([stepsRow(step(undefined), step(''), { key: 'z', text: 'z', preview: 'z', tool: 42 })])
    expect(g).toMatchObject({ category: 'other', count: 3 })
    expect(g.detail).toBe('unknown ×3')
  })

  test('prototype-like names are not treated as known tools', () => {
    expect(categoryOf('constructor')).toBe('other')
    expect(categoryOf('__proto__')).toBe('other')
    expect(categoryOf('toString')).toBe('other')
  })
})

describe('groupSteps: empty input and purity', () => {
  test('empty input gives no rows', () => {
    expect(groupSteps()).toEqual([])
    expect(groupSteps([])).toEqual([])
  })

  test('a steps row with no items adds nothing', () => {
    expect(groupSteps([stepsRow()])).toEqual([])
  })

  test('does not mutate its input and is deterministic', () => {
    const input = [stepsRow(step('read_file', 'a'), step('edit_file', 'b')), msg('assistant', 'ok')]
    const before = JSON.stringify(input)
    const first = groupSteps(input)
    expect(JSON.stringify(input)).toBe(before)
    expect(groupSteps(input)).toEqual(first)
  })

  test('preview falls back to truncated text when no preview is given', () => {
    const [g] = groupSteps([{ kind: 'steps', key: 's', label: '', items: [{ key: 'k', text: 'x'.repeat(300), tool: 'search' }] }])
    expect(g.items[0].preview).toHaveLength(120)
  })
})
