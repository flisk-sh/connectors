// Some descriptions also live in another repo, which reads them at run time. Fails when a copy differs.
// Run: node check-chat-copy.mjs
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { studioCopyProblems } from './studio-copy.mjs';
import { fleetCopyProblems } from './fleet-copy.mjs';

// Add an entry here for any remote copy fetched over HTTP at run time.
const COPIES = [];
let bad = 0;
for (const [file, url] of COPIES) {
  const res = await fetch(url);
  if (res.status === 404) { console.log(`${file}: no copy at ${url} yet, nothing to compare`); continue; }
  if (!res.ok) { console.error(`${file}: could not read the copy (${res.status})`); bad++; continue; }
  if (!isDeepStrictEqual(await res.json(), JSON.parse(readFileSync(new URL(`connectors/${file}`, import.meta.url), 'utf8')))) { console.error(`${file}: differs from ${url}`); bad++; }
  else console.log(`${file}: matches`);
}

// Studio: chat's copy is a file in a sibling checkout (or CHAT_STUDIO_JSON). Its origin and links must match the gateway's.
// In CI the copy must be there (check.yml checks chat out); a missing copy there is a failure, not a silent pass.
const chatStudio = process.env.CHAT_STUDIO_JSON || fileURLToPath(new URL('../chat/capabilities/studio.json', import.meta.url));
if (!existsSync(chatStudio)) {
  if (process.env.CI) { console.error(`studio.json: no chat copy at ${chatStudio}; check.yml must check out flisk-sh/chat`); bad++; }
  else console.log(`studio.json: no chat copy at ${chatStudio}, nothing to compare`);
}
else {
  const problems = studioCopyProblems(JSON.parse(readFileSync(chatStudio, 'utf8')), JSON.parse(readFileSync(new URL('connectors/studio.json', import.meta.url), 'utf8')));
  for (const p of problems) console.error(`studio.json: ${p}`);
  if (problems.length) bad++;
  else console.log('studio.json: matches chat');
}

// Fleet: chat's copy (capabilities/fleet.json) is read at run time for pod routes (service: "fleet" -> "fleet-computers").
const chatFleet = process.env.CHAT_FLEET_JSON || (process.env.CHAT_CAPABILITIES_DIR ? `${process.env.CHAT_CAPABILITIES_DIR}/fleet.json` : fileURLToPath(new URL('../chat/capabilities/fleet.json', import.meta.url)));
if (!existsSync(chatFleet)) {
  if (process.env.CI) { console.error(`fleet-computers.json: no chat copy at ${chatFleet}; check.yml must check out flisk-sh/chat`); bad++; }
  else console.log(`fleet-computers.json: no chat copy at ${chatFleet}, nothing to compare`);
}
else {
  const problems = fleetCopyProblems(JSON.parse(readFileSync(chatFleet, 'utf8')), JSON.parse(readFileSync(new URL('connectors/fleet-computers.json', import.meta.url), 'utf8')));
  for (const p of problems) console.error(`fleet-computers.json: ${p}`);
  if (problems.length) bad++;
  else console.log('fleet-computers.json: matches chat');
}
process.exit(bad ? 1 : 0);
