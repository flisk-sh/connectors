// The changed lines of one text file, as a unified diff. The person reads this before a change to their code is saved (ADR 0161),
// so it is made here from the two texts and never by the app or a model.
// Finding the smallest difference costs lines x lines. A request has little processor time, so a budget is shared by all files of one
// change. Past it the differing middle is shown as removed and added whole: longer to read, and still complete.
const CONTEXT = 3;
export const CELL_BUDGET = 1_000_000;

// A last line without a line break carries git's own note, so that adding or removing only that break is a visible change.
const NO_BREAK = '\n\\ No newline at end of file';
function linesOf(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  else lines[lines.length - 1] += NO_BREAK;
  return lines;
}

// [sign, line] for the middle part: ' ' kept, '-' removed, '+' added.
function middle(a, b, budget) {
  const cells = (a.length + 1) * (b.length + 1);
  if (cells > budget.left) return [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
  budget.left -= cells;
  const w = b.length + 1;
  const common = new Uint32Array(cells); // common[i * w + j]: the longest common part of a from i and b from j
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * w + j] = a[i] === b[j] ? common[(i + 1) * w + j + 1] + 1 : Math.max(common[(i + 1) * w + j], common[i * w + j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push([' ', a[i]]); i++; j++; }
    else if (common[(i + 1) * w + j] >= common[i * w + j + 1]) out.push(['-', a[i++]]);
    else out.push(['+', b[j++]]);
  }
  while (i < a.length) out.push(['-', a[i++]]);
  while (j < b.length) out.push(['+', b[j++]]);
  return out;
}

/**
 * @param {string} before @param {string} after
 * @param {{ left: number }} [budget] shared by the files of one change
 * @returns {{ added: number, removed: number, patch: string }}
 */
export function lineDiff(before, after, budget) {
  const cells = budget ?? { left: CELL_BUDGET };
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ops = [
    ...a.slice(0, head).map((l) => [' ', l]),
    ...middle(a.slice(head, a.length - tail), b.slice(head, b.length - tail), cells),
    ...a.slice(a.length - tail).map((l) => [' ', l]),
  ];

  // Which lines are shown: every change, and CONTEXT lines around it.
  const shown = new Uint8Array(ops.length);
  ops.forEach(([sign], at) => { if (sign !== ' ') shown.fill(1, Math.max(0, at - CONTEXT), at + CONTEXT + 1); });

  const out = [];
  let added = 0;
  let removed = 0;
  let oldLine = 1;
  let newLine = 1;
  let hunk = null;
  const close = () => {
    if (!hunk) return;
    const from = (start, count) => `${count === 0 ? start - 1 : start},${count}`;
    out.push(`@@ -${from(hunk.old, hunk.olds)} +${from(hunk.new, hunk.news)} @@`, ...hunk.lines);
    hunk = null;
  };
  ops.forEach(([sign, line], at) => {
    if (!shown[at]) close();
    else {
      hunk ??= { old: oldLine, new: newLine, olds: 0, news: 0, lines: [] };
      hunk.lines.push(sign + line);
      if (sign !== '+') hunk.olds++;
      if (sign !== '-') hunk.news++;
    }
    if (sign !== '+') oldLine++;
    if (sign !== '-') newLine++;
    if (sign === '+') added++;
    if (sign === '-') removed++;
  });
  close();
  return { added, removed, patch: out.join('\n') };
}
