// Compares connectors/studio.json with chat's copy (capabilities/studio.json in flisk-sh/chat). Chat calls the gateway with
// its own action ids, so the ids must be the gateway's ids, and every link must be the one the adapter answers.
// Returns a list of problems; an empty list means the copies agree.
import { LINKS, STUDIO_ORIGIN } from './worker/src/adapters/studio.js';

export function studioCopyProblems(chat, gateway) {
  const out = [];
  if (chat.origin !== gateway.origin) out.push(`origin ${chat.origin} differs from the gateway origin ${gateway.origin}`);
  const gw = new Map(gateway.capabilities.map((c) => [c.id, c]));
  const chatIds = new Set();
  for (const c of chat.capabilities || []) {
    chatIds.add(c.id);
    if (!gw.has(c.id)) { out.push(`chat action ${c.id} is not a studio gateway action (gateway ids: ${[...gw.keys()].join(', ')})`); continue; }
    const want = `${STUDIO_ORIGIN}${LINKS[c.id]}`;
    if (c.link !== want) out.push(`${c.id}: chat link ${c.link} is not the adapter link ${want}`);
  }
  for (const id of gw.keys()) if (!chatIds.has(id)) out.push(`gateway action ${id} is missing from chat`);
  return out;
}
