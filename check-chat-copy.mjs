// Some descriptions also live in another repo, which reads them at run time. Fails when a copy differs.
// Run: node check-chat-copy.mjs
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

// Fleet's copy in chat (capabilities/fleet.json) is removed by the port (ADR 0110): its catalog is now connectors/fleet-computers.json,
// built from the adapter, and it differs from the old chat file on purpose. Add an entry here only for a copy that is still read at run time.
const COPIES = [];
let bad = 0;
for (const [file, url] of COPIES) {
  const res = await fetch(url);
  if (res.status === 404) { console.log(`${file}: no copy at ${url} yet, nothing to compare`); continue; }
  if (!res.ok) { console.error(`${file}: could not read the copy (${res.status})`); bad++; continue; }
  if (!isDeepStrictEqual(await res.json(), JSON.parse(readFileSync(new URL(`connectors/${file}`, import.meta.url), 'utf8')))) { console.error(`${file}: differs from ${url}`); bad++; }
  else console.log(`${file}: matches`);
}
process.exit(bad ? 1 : 0);
