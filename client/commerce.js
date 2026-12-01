// Thor commerce phrase parser, ported from chat's src/plugin-commerce.js (ADR 0106). Read only, and no model: matched word by word
// (case-insensitive). "show shop products", "list shop collections" and "open product <handle>". Every command starts with a fixed verb,
// so a question ("how do I show shop products") or a request to build a shop never matches. Nothing here adds to a cart or pays.
// The shop's phrases also live in connectors/commerce.json ("voice"); apps call the gateway's commerce actions with what this returns.
import { words } from './words.js';

const HANDLE = /^[A-Za-z0-9_.:~-]{1,200}$/;

// Drops trailing . , ! ? with a loop, not a regex, so a long run of them cannot cost super-linear time.
const trimEnd = (s) => {
  let e = s.length;
  while (e > 0 && '.,!?'.includes(s[e - 1])) e--;
  return s.slice(0, e);
};

// {cmd: 'products'} | {cmd: 'collections'} | {cmd: 'get-product', handle} for a command, or null for anything else.
export function parseCommerceCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 120) return null;
  const w = words(raw);
  const l = w.map((x) => trimEnd(x.toLowerCase()));
  if ((l[0] === 'show' || l[0] === 'list') && l[1] === 'shop' && l.length === 3) {
    if (l[2] === 'products') return { cmd: 'products' };
    if (l[2] === 'collections') return { cmd: 'collections' };
  }
  if (l[0] === 'open' && l[1] === 'product' && l.length === 3) {
    const handle = trimEnd(w[2]);
    return HANDLE.test(handle) ? { cmd: 'get-product', handle } : null;
  }
  return null;
}
