// Web search phrase parsers (ADR 0108). Ported from chat's src/plugin-search.js and the decision parts of src/lookup.js
// (searchWords, mentionName, wantsLookup). Pure: no network, no state. Apps call the gateway's web-search.search,
// web-search.lookup or web-search.mentions with what these return.
// Every command starts with a fixed phrase, so a question or a request to build a search engine never matches, and
// there is no regex to backtrack on the command itself.
import { words } from './words.js';

const MAX_INPUT = 200;

// {cmd: 'web-search', query} for "search the web for ...", "web search ...", or null. The query keeps the casing and
// punctuation it was typed with.
export function parseSearchCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > MAX_INPUT) return null;
  const w = words(raw);
  const l = w.map((x) => x.toLowerCase());
  let i = 0;
  if (l[0] === 'search' && l[1] === 'the' && l[2] === 'web') i = 3;
  else if (l[0] === 'search' && l[1] === 'web') i = 2;
  else if (l[0] === 'web' && l[1] === 'search') i = 2;
  else return null;
  if (l[i] === 'for') i++;
  const query = w.slice(i).join(' ').trim();
  return query ? { cmd: 'web-search', query } : null;
}

// Words that carry no subject. Wikipedia's search needs every word to match, so "is this the best song yes not" finds
// nothing until these are gone.
export const FILLER = new Set(`a an the this that these those it its is are was were be been am do does did has have had can could
should would will shall may might must and or but not no yes yeah ok okay please thanks thank you your me my we our i they them he
she his her of in on at to for from with about by as than then so too very really just also some any all more most
what which who whom whose when where why how much many tell say explain describe give show know think
best better good bad great worst worse favourite favorite greatest top right wrong true false ever`.split(/\s+/));

const GREETING = /^\s*(hi|hello|hey|yo|thanks|thank you|thx|ok|okay|bye|good (morning|evening|night)|привіт|дякую|добрий день|hola|gracias)\b[\s!.?]*$/i;
// Live data has its own playbooks (news, prices, weather), and an encyclopedia is the wrong source for it.
// A request to make something (a picture, a logo, a page) is not a question about the world.
const MAKE = /^\s*(?:(?:please|pls|can you|could you|will you|i want you to|будь ласка)[\s,]+)*(?:(?:generate|draw|paint|sketch|render|make|create|design|згенеруй|намалюй|зроби|створи)(?!\p{L})|(?:an?\s+|one\s+)?(?:photo|image|pic|drawing|illustration|logo|фото|картинка|малюнок|зображення)\s+(?:of|з|із)\s)/iu;
const LIVE = /\b(news|headlines?|weather|forecast|price|bitcoin|btc|eth|crypto|stock|exchange rate|today|tonight|tomorrow|right now|latest|score)\b/i;
const MENTION_Q = /\b(?:who|where|which|what)\b[^.?\n]{0,30}?\b(?:cited|cites|citing|mentions?|mentioned|links? to|linked to|backlinks? (?:to|for)|references?|talks? about|wrote about|written about)\s+(?:to\s+)?["'“]?([\p{L}\p{N}][\p{L}\p{N}._/@:-]*(?:\.[\p{L}]{2,})?)/iu;

// The words of a text, lowercased (letters, digits, and the symbols inside a name such as c++ or node.js).
export const wordsOf = (s) => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'+#.-]*/gu) || [];

// The search words for a question: its subject without the filler. '' means there is nothing to look up.
export function searchWords(task) {
  const kept = wordsOf(String(task ?? '').slice(0, 300)).map((w) => w.replace(/[.'-]+$/, '')).filter((w) => w.length > 1 && !FILLER.has(w));
  return [...new Set(kept)].slice(0, 8).join(' ');
}

// "who cited flisk.sh", "who mentions github.com/x/y": a name whose mentions to search for (the mentions action).
// '' when the question is not one of those.
export function mentionName(task) {
  const m = String(task ?? '').slice(0, 300).match(MENTION_Q);
  const name = m?.[1]?.replace(/^https?:\/\/(www\.)?/i, '').replace(/[.,;:/]+$/, '');
  return name && name.length >= 3 && !FILLER.has(name.toLowerCase()) ? name : '';
}

// A plain question about the world: not a build, not a greeting, not live data, no link to read. True when the lookup
// action should ground the answer. A question with a name (a capital letter that does not open a sentence) or with enough
// subject words to find one page qualifies.
export function wantsLookup(task, { building = false, files = 0 } = {}) {
  const t = String(task ?? '').trim();
  if (building || files || !t || t.length > 400) return false;
  if (mentionName(t)) return true;
  if (GREETING.test(t) || LIVE.test(t) || MAKE.test(t) || /https?:\/\//i.test(t)) return false;
  const named = /(?<![.!?]\s)(?<=\S\s+)["'“«(]?\p{Lu}[\p{L}\p{N}]+/u.test(t);
  const n = searchWords(t).split(' ').filter(Boolean).length;
  return n >= 3 || (named && n >= 1);
}
