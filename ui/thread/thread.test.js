import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { groupSteps } from './step-groups.js';
import { duration, pasteable, stepGroups, threadRows, toolCalls, toolLineView, transcriptRows, turns } from './thread.js';
import { asKit, declaration, threadRules } from './copy.mjs';

test('a failed or refused call never reads like a success', () => {
  expect(toolLineView('Updated src/math.js Failed')).toMatchObject({ verb: 'Updated', files: ['src/math.js'], failed: true, refused: false });
  expect(toolLineView('Not done: Write NEW.md (not approved)')).toMatchObject({ verb: 'Not done', files: [], refused: true });
  expect(toolLineView('some output', 'Other')).toMatchObject({ verb: 'Other', rest: 'some output' });
});

test('tool lines become call rows with status and line counts', () => {
  const calls = toolCalls([{ key: 'a', text: 'Updated app.js +3 -1' }, { key: 'b', text: 'Ran bun test Failed' }]);
  expect(calls[0]).toMatchObject({ name: 'Updated', target: 'app.js', status: 'complete', additions: 3, deletions: 1 });
  expect(calls[1]).toMatchObject({ name: 'Ran', target: 'bun test', status: 'error' });
});

describe('transcriptRows', () => {
  test('folds neighbouring tool messages, marks the session notice and keeps text as data', () => {
    const rows = transcriptRows([
      { role: 'assistant', content: 'Claude Code 2.1.332 on this computer, signed in with claude.ai. Mode: plan. It goes to Anthropic under your own account.' },
      { role: 'tool', content: 'one' },
      { role: 'tool', content: 'y'.repeat(200) },
      { role: 'assistant', content: '<img src=x>' },
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['message', 'steps', 'message']);
    expect(rows[0].role).toBe('notice');
    expect(rows[1].label).toBe('2 steps');
    expect(rows[1].items[1].preview).toHaveLength(120);
    expect(rows[2].text).toBe('<img src=x>');
    expect(transcriptRows()).toEqual([]);
  });

  test('parallel subagents each keep their own steps and state, and share one card', () => {
    const rows = transcriptRows([
      { role: 'tool', content: 'Agent one', spawn: 'a' },
      { role: 'tool', content: 'Agent two', spawn: 'b' },
      { role: 'tool', content: 'Ran ls', parent: 'b' },
      { role: 'tool', content: '', parent: 'a', done: 'ok', detail: 'found it' },
    ]);
    expect(rows.map((r) => [r.title, r.status, r.steps.length, r.result])).toEqual([['one', 'complete', 0, 'found it'], ['two', 'running', 1, undefined]]);
    expect(threadRows(groupSteps(rows)).map((r) => [r.kind, r.agents.length])).toEqual([['agents', 2]]);
  });
});

test('turns fold the work between the ask and the last answer; calls of one kind group', () => {
  const [turn] = turns(transcriptRows([
    { role: 'user', content: 'go', at: 1000 },
    { role: 'assistant', content: 'looking' },
    { role: 'tool', content: 'Read a.ts' },
    { role: 'assistant', content: 'done', at: 182000 },
  ]));
  expect([turn.ask.text, turn.work.length, turn.answer[0].text, duration(turn.ms)]).toEqual(['go', 2, 'done', '3m 1s']);
  const groups = stepGroups(toolCalls([{ key: '1', text: 'Read a.ts' }, { key: '2', text: 'Explored foo' }, { key: '3', text: 'Wrote a.ts +4' }, { key: '4', text: 'Wrote b.ts +1' }]));
  expect(groups.map((g) => `${g.verb} ${g.summary}`)).toEqual(['Explored 1 file, 1 search', 'Wrote 2 files']);
});

test('a command with no result is running, in a row of its own', () => {
  const [, steps] = transcriptRows([{ role: 'user', content: 'go' }, { role: 'tool', content: 'Ran ls', call: 'c1', detail: '' }, { role: 'tool', content: 'Ran sleep 9', call: 'c2' }]);
  const calls = toolCalls(steps.items);
  expect(calls.map((c) => c.running === true)).toEqual([false, true]);
  expect(stepGroups(calls)).toHaveLength(2);
});

test('only one plain line can be pasted into a terminal', () => {
  expect(['ls -la', 'ls\n', 'a\u202eb', ''].map(pasteable)).toEqual([true, false, false, false]);
});

describe('the kit itself', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');

  test('is self-contained and uses no inline style', () => {
    for (const file of ['Steps.tsx', 'ModelPicker.tsx', 'SkillPicker.tsx', 'step-groups.js', 'thread.js']) {
      expect(read(file)).not.toMatch(/from '\.\.|style=/);
    }
  });

  test('has a style rule for each fl- class the components use', () => {
    const css = threadRules(read('thread.css')).join('\n');
    // fl-main and fl-preview are the app's own areas, which reveal() only searches.
    const used = [...new Set(read('Steps.tsx').match(/fl-[a-z-]*[a-z]/g))].filter((name) => !['fl-main', 'fl-preview'].includes(name));
    expect(used.filter((name) => !css.includes(`.${name}`))).toEqual([]);
  });

  test('the copy check reads declarations, imports and CSS rules', () => {
    const source = 'export const A = 1\n// note\nfunction f() {\n  return A\n}\nconst B = {\n  x: 1,\n}\n';
    expect(['A', 'f', 'B', 'none'].map((n) => declaration(source, n))).toEqual(['const A = 1', 'function f() {\n  return A\n}', 'const B = {\n  x: 1,\n}', null]);
    expect(asKit("from '../web/model.js'", '../web/model.js')).toBe("from './thread.js'");
    expect(threadRules('/* c */ .fl-neg {\n color: red;\n}\n.fl-x span:not(.fl-neg) { a: b }\n.fl-lights { a: b }')).toEqual(['.fl-neg { color: red; }']);
  });
});
