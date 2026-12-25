// The changed lines a person reads before a change is saved. git itself is the judge: applying the diff to the old text must give the new one.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineDiff } from '../src/line-diff.js';

function applied(before, patch) {
  const dir = mkdtempSync(join(tmpdir(), 'diff-'));
  try {
    writeFileSync(join(dir, 'f'), before);
    writeFileSync(join(dir, 'p'), `--- a/f\n+++ b/f\n${patch}\n`);
    const r = Bun.spawnSync(['git', 'apply', '--unidiff-zero', '--whitespace=nowarn', 'p'], { cwd: dir });
    if (r.exitCode !== 0) throw new Error(`${r.stderr}\n${patch}`);
    return readFileSync(join(dir, 'f'), 'utf8');
  } finally {
    rmSync(dir, { recursive: true });
  }
}
const many = (n, f = (i) => `line ${i}`) => `${Array.from({ length: n }, (_, i) => f(i)).join('\n')}\n`;

describe('line diff', () => {
  test.each([
    ['one line', 'a\nb\nc\n', 'a\nB\nc\n'],
    ['two far places', many(60), many(60, (i) => (i === 5 || i === 50 ? `new ${i}` : `line ${i}`))],
    ['added at the start and the end', 'a\n', 'x\na\ny\n'],
    ['the last line break goes', 'a\nb\n', 'a\nb'],
    ['the last line break comes', 'a\nb', 'a\nb\n'],
    ['Windows line ends', 'a\r\nb\r\n', 'a\r\nc\r\n'],
    ['moved lines', 'a\nb\nc\nd\ne\n', 'd\ne\na\nb\nc\n'],
    ['empty lines', '\n\n\na\n', '\n\na\n\n'],
  ])('%s: git applies it to the same text', (_, before, after) => {
    expect(applied(before, lineDiff(before, after).patch)).toBe(after);
  });

  test('a new and a deleted file show every line', () => {
    expect(lineDiff('', 'a\nb\n')).toEqual({ added: 2, removed: 0, patch: '@@ -0,0 +1,2 @@\n+a\n+b' });
    expect(lineDiff('a\nb\n', '')).toEqual({ added: 0, removed: 2, patch: '@@ -1,2 +0,0 @@\n-a\n-b' });
  });

  test('past the budget the diff is longer, never incomplete', () => {
    const before = many(40);
    const after = many(40, (i) => (i % 2 ? `line ${i}` : `new ${i}`));
    const small = lineDiff(before, after);
    const large = lineDiff(before, after, { left: 10 });
    expect(large.added).toBeGreaterThan(small.added);
    expect(applied(before, large.patch)).toBe(after);
  });

  test('the budget is shared by the files of one change', () => {
    const budget = { left: 500 };
    lineDiff(many(15), many(15, (i) => `x${i}`), budget);
    expect(budget.left).toBe(500 - 16 * 16);
  });
});
