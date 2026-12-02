// Google Drive phrase parser (ADR 0103, moved to connectors by ADR 0112). Ported from chat's src/plugin-gdrive.js.
// "open my drive", "search drive for ...", "look up google drive ...", "open drive file ...". Matched word by word
// (case-insensitive); the query and the file name keep the casing and punctuation they were typed with.
// Every command starts with a fixed verb, so questions and code requests never match, and no regex backtracks.
// Apps call the gateway's google-drive.search_files, open_file or open_drive with what these return.
import { words } from './words.js';

const MAX_INPUT = 120;

// {cmd: 'open-drive'} | {cmd: 'search-drive', query} | {cmd: 'open-file', target} | null.
export function parseGdriveCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > MAX_INPUT) return null;
  const w = words(raw);
  const l = w.map((x) => x.toLowerCase());

  if (l.length === 3 && l[0] === 'open' && l[1] === 'my' && l[2].replace(/[.,!?]+$/, '') === 'drive') return { cmd: 'open-drive' };

  let i = 1;
  let search = false;
  if (['search', 'find'].includes(l[0])) search = true;
  else if (l[0] === 'look' && l[1] === 'up') {
    search = true;
    i = 2;
  } else if (!['open', 'read', 'show'].includes(l[0])) return null;

  if (l[i] === 'google') i++;
  if (l[i] !== 'drive') return null;
  i++;

  if (search) {
    if (l[i] === 'for') i++;
    const query = w.slice(i).join(' ').trim();
    return query ? { cmd: 'search-drive', query } : null;
  }
  if (l[i] !== 'file') return null;
  const target = w.slice(i + 1).join(' ').trim();
  return target ? { cmd: 'open-file', target } : null;
}
