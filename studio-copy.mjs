// Compares connectors/studio.json with chat's copy (capabilities/studio.json in flisk-sh/chat). Chat does not call the gateway's
// studio actions: it keeps its own ids (photo-editor, pdf-tools) for its phrase parsers and frame, and it only opens links.
// So the contract is the origin, and every link chat lists must be one the studio adapter answers. Chat's ids need not match
// the gateway's, and a gateway action chat does not list is not a problem.
// Returns a list of problems; an empty list means the copies agree.
import { LINKS, STUDIO_ORIGIN } from './worker/src/adapters/studio.js';

const ANSWERED = new Set(Object.values(LINKS).map((path) => `${STUDIO_ORIGIN}${path}`));

export function studioCopyProblems(chat, gateway) {
  const out = [];
  if (chat.origin !== gateway.origin) out.push(`origin ${chat.origin} differs from the gateway origin ${gateway.origin}`);
  for (const c of chat.capabilities || []) {
    if (!ANSWERED.has(c.link)) out.push(`chat action ${c.id} links to ${c.link}, which the studio adapter does not answer (answers: ${[...ANSWERED].join(', ')})`);
  }
  return out;
}
