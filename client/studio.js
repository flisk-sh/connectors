// Studio phrase parser (ADR 0111). Ported from chat's web/src/studio-commands.js, the part the studio connector owns:
// "remove the background" (open_editor, removeBackground), "crop to square" / "crop this to 16:9" (crop), and
// "read the text" (OCR, from ./ocr.js). Returns {cmd, ...} for a request Studio can do, or null for anything else.
// Sign a PDF, favicons, HEIC, memes and social sizes are not here yet: they stay in chat until their connectors exist.
import { parseOcrCommand } from './ocr.js';

const WORDS = { one: 1, two: 2, three: 3, four: 4, nine: 9, sixteen: 16 };
const SHAPES = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2'];
// Non-photo requests that mention "crop" (a question, a writing task, a how-to) are not a Studio crop.
const NON_PHOTO = /(?:^(?:what|why|how|when|where|who)\b)|\b(?:write|story|poem|essay|caption|ideas?|tips?|guide|tutorial|explain|describe|build|website|clone|script)\b/;

// "16:9", "16x9", "16 by 9", "sixteen to nine", or "square".
function shapeOf(t) {
  if (/\bsquare\b/.test(t)) return '1:1';
  const n = t.replace(/\b(one|two|three|four|nine|sixteen)\b/g, (w) => WORDS[w]);
  const m = n.match(/\b(\d+) ?(?:[:x]|by|to) ?(\d+)\b/);
  const id = m && m[1] + ':' + m[2];
  return SHAPES.includes(id) ? id : null;
}

// "Remove the background" in a clause that says not to ("don't remove the background", "remove the text and keep the
// background") is not a removal request. Clauses split on and/but/then/or; a negation or keep word in the clause vetoes it.
const REMOVE_BG = /\b(remove|delete|erase|clear|cut out|get rid of|take off|take out|drop)\b.*\b(background|backdrop)\b/;
const CUT_SUBJECT = /\bcut out (the |this )?(subject|person|object)\b/;
const BG_REMOVER = /\b(background|backdrop) (remover|removal)\b/;
const NEGATED = /\b(don['\u2019]?t|do not|never|no|not|keep|stop)\b/;
function asksToRemoveBackground(t) {
  return t.split(/\b(?:and|but|then|or)\b/).some((c) => !NEGATED.test(c) && (REMOVE_BG.test(c) || CUT_SUBJECT.test(c) || BG_REMOVER.test(c)));
}

export function parseStudioCommand(text) {
  const t = String(text || '').toLowerCase().replace(/[.,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 80) return null;
  if (asksToRemoveBackground(t)) return { cmd: 'removeBackground' };
  if (/\bcrop\b/.test(t) && !NON_PHOTO.test(t)) return { cmd: 'crop', ratio: shapeOf(t) };
  return parseOcrCommand(t);
}
