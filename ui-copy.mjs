// The thread kit in ui/thread is a copy of flisk-sh/code. Fails when a copy differs. Not run by CI.
// Run: node ui-copy.mjs   (CODE_DIR=<code checkout>, default ../code)
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DECLARATIONS, FILES, PICKER_CLASS, asKit, declaration, threadRules } from './ui/thread/copy.mjs';

const code = process.env.CODE_DIR || fileURLToPath(new URL('../code', import.meta.url));
if (!existsSync(`${code}/app/astryx/Steps.tsx`)) {
  if (process.env.CODE_DIR) { console.error(`ui/thread: no code checkout with app/astryx/Steps.tsx at ${code}`); process.exit(1); }
  console.log(`ui/thread: no code checkout at ${code}, nothing to compare`);
  process.exit(0);
}
const kit = (file) => readFileSync(new URL(`ui/thread/${file}`, import.meta.url), 'utf8');
const theirs = (file) => (existsSync(`${code}/${file}`) ? readFileSync(`${code}/${file}`, 'utf8') : '');
let bad = 0;
const report = (name, problems) => {
  for (const p of problems) console.error(`${name}: ${p}`);
  if (problems.length) bad++;
  else console.log(`${name}: matches code`);
};

for (const [file, [from, spec]] of Object.entries(FILES)) report(file, asKit(theirs(from), spec) === kit(file) ? [] : [`differs from ${from}`]);

const ours = kit('thread.js');
for (const [file, names] of Object.entries(DECLARATIONS)) {
  const source = theirs(file);
  report(`thread.js (from ${file})`, names.filter((n) => declaration(source, n) === null || declaration(source, n) !== declaration(ours, n)).map((n) => `${n} differs`));
}

for (const [file, classes] of [['thread.css'], ['pickers.css', PICKER_CLASS]]) {
  const [mine, other] = [threadRules(kit(file), classes), threadRules(theirs('app/astryx/shell.css'), classes)];
  report(file, [...mine.filter((r) => !other.includes(r)).map((r) => `only in the kit: ${r}`), ...other.filter((r) => !mine.includes(r)).map((r) => `only in code: ${r}`)]);
}
process.exit(bad ? 1 : 0);
