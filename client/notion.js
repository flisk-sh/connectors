// Notion phrase parser, ported from chat's src/plugin-notion.js (ADR 0104).
// "save to notion", "save X to notion", "search notion for ...", "create a notion page titled ...".
// Matched word by word (case-insensitive); titles and queries are built from the original words, so casing and
// punctuation stay. No regex to backtrack, and every command starts with a fixed verb, so questions and code requests never match.
// Apps call the gateway's notion.search and notion.create-page with what this returns (create-page needs an approval).
import { words } from './words.js';

const MAX_LENGTH = 200;

// {cmd: 'save-to-notion' | 'search-notion' | 'create-page', ...} for a Notion command, or null for anything else.
export function parseNotionCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > MAX_LENGTH) return null;
  const w = words(raw);
  const l = w.map((x) => x.toLowerCase());
  const verb = l[0];

  if (verb === 'save') {
    const end = l.length - 2;
    if (end < 1 || l[end] !== 'to' || l[end + 1].replace(/[.,!?]+$/, '') !== 'notion') return null;
    return { cmd: 'save-to-notion', title: w.slice(1, end).join(' ').trim() };
  }

  if (['search', 'find', 'open'].includes(verb)) {
    if (l[1] !== 'notion') return null;
    const i = l[2] === 'for' ? 3 : 2;
    const query = w.slice(i).join(' ').trim();
    return query ? { cmd: 'search-notion', query } : null;
  }

  if (['create', 'add'].includes(verb)) {
    let i = 1;
    if (l[i] === 'a') i++;
    if (l[i] !== 'notion' || l[i + 1] !== 'page') return null;
    i += 2;
    if (['for', 'titled'].includes(l[i])) i++;
    const title = w.slice(i).join(' ').trim();
    return title ? { cmd: 'create-page', title } : null;
  }

  return null;
}
