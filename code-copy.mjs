// The keyless read connectors in flisk-sh/code (packages/core/src/connectors) are copies of this repo. Not run by CI.
// Run: node code-copy.mjs           fails when a copy differs
//      node code-copy.mjs --write   writes the copies
// CODE_DIR=<code checkout>, default ../code
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const code = process.env.CODE_DIR || fileURLToPath(new URL('../code', import.meta.url));
if (!existsSync(`${code}/packages/core/src`)) {
  if (process.env.CODE_DIR) { console.error(`code-copy: no code checkout at ${code}`); process.exit(1); }
  console.log(`code-copy: no code checkout at ${code}, nothing to compare`);
  process.exit(0);
}
const source = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');

// The adapters import only readCappedText from worker/src/http.js; the rest of that file is the gateway's token check.
const reader = /^export async function readCappedText[\s\S]*?\n}\n/m.exec(source('worker/src/http.js'));
if (!reader) { console.error('code-copy: readCappedText not found in worker/src/http.js'); process.exit(1); }

const copies = {
  'adapters/maps.js': source('worker/src/adapters/maps.js'),
  'adapters/weather.js': source('worker/src/adapters/weather.js'),
  'http.js': `// Copied from flisk-sh/connectors worker/src/http.js by code-copy.mjs. Do not edit here.\n${reader[0]}`,
  'maps.json': source('connectors/maps.json'),
  'weather.json': source('connectors/weather.json'),
};

const write = process.argv.includes('--write');
let bad = 0;
for (const [file, text] of Object.entries(copies)) {
  const to = `${code}/packages/core/src/connectors/${file}`;
  if (write) {
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
    console.log(`${file}: written`);
  } else if (existsSync(to) && readFileSync(to, 'utf8') === text) console.log(`${file}: matches`);
  else { console.error(`${file}: differs`); bad++; }
}
process.exit(bad ? 1 : 0);
