// Fact lookup helpers (ADR 0108 and 0112). Ported from chat's src/lookup.js: the pure decisions that pick which
// Wikipedia pages may ground an answer. Nothing here calls the network. The fetch and the page list stay in the
// connector (web-search.lookup, worker/src/adapters/web-search.js), which runs these same rules on the pages it reads.
// The search words and the question-level decisions (searchWords, mentionName, wantsLookup) are in ./web-search.js.
import { FILLER, searchWords, wordsOf } from './web-search.js';

// Which Wikipedia: Ukrainian for a question in Ukrainian or other Cyrillic, English otherwise.
export const wikiFor = (task) => (/[Ѐ-ӿ]/.test(String(task ?? '')) ? 'uk' : 'en');

// The MediaWiki search request for a question: opening paragraphs of up to four pages, with their addresses.
// '' when the question has no search words.
export function wikiSearchUrl(task, limit = 4) {
  const q = searchWords(task);
  if (!q) return '';
  const u = new URL(`https://${wikiFor(task)}.wikipedia.org/w/api.php`);
  const params = { action: 'query', generator: 'search', gsrsearch: q, gsrlimit: String(limit), prop: 'extracts|info', exintro: '1', explaintext: '1', exlimit: String(limit), exchars: '700', inprop: 'url', format: 'json' };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

// A found page is a source only if the question names it: every word of its title is in the question (the part in
// brackets, as in "Inception (soundtrack)", aside). A search always returns something, and a page that only shares one
// word with the question is about something else.
export function related(title, task) {
  const asked = new Set(wordsOf(task));
  const named = wordsOf(String(title ?? '').replace(/\s*\([^)]*\)\s*$/, '')).filter((w) => w.length > 1 && !FILLER.has(w));
  return named.length > 0 && named.every((w) => asked.has(w));
}

// And the page has to be about the question, not only named in it: "how much sleep do adults need" finds a TV series
// called "Adults", whose text says nothing of sleep. So when the title leaves two or more of the question's subject
// words uncovered, one of those must be in the text.
export function about(page, task) {
  const inTitle = new Set(wordsOf(page?.title));
  const rest = searchWords(task).split(' ').filter((w) => w && !inTitle.has(w));
  const low = String(page?.text ?? '').toLowerCase();
  return rest.length < 2 || rest.some((w) => low.includes(w));
}

// Keeps the pages a question can be grounded on: related and about, best first, at most `limit`, each as { title, url, text }.
export function keepSources(pages, task, limit = 2) {
  return (Array.isArray(pages) ? pages : [])
    .filter((p) => p?.title && p?.extract && p?.fullurl && related(p.title, task) && about({ title: p.title, text: p.extract }, task))
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .slice(0, limit)
    .map((p) => ({ title: String(p.title), url: String(p.fullurl), text: String(p.extract).replace(/\s+/g, ' ').trim().slice(0, 700) }));
}
