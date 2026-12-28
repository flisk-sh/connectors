// Web search (ADR 0108). Ported from chat's src/search.js, src/lookup.js and src/widgets.js (the web reader).
// Actions:
//   search    search.flisk.si, the one place that asks outside sources and leaves results out for all Flisk sites
//             (its ADRs 0009 and 0010): {results: [{title,url,snippet,source}]}. When it does not answer there is no other way.
//   lookup    Wikipedia opening paragraphs for a plain question, only pages the question names and that are about it.
//   mentions  where a name is written about: Hacker News, GitHub, npm and Wikipedia.
//   read      a public page or feed as text, with the private-address guard and every redirect hop checked.
// Results are data, never Markdown. The fetch is the gateway's, so tests stub it. No query text is logged.
// Upstream failures are thrown as 502 (the gateway answers 502 upstream); bad input is thrown as 400.

const SEARCH_URL = 'https://search.flisk.si';
const MAX_RESULTS = 6;
const MAX_QUERY = 200;
const SOURCE_TIMEOUT_MS = 4000;
const LOOKUP_TIMEOUT_MS = 2500;
const PAGE_LIMIT = 400000; // bytes of a page or feed read
const JSON_LIMIT = 1048576; // bytes of any JSON or search answer read
const FEED_ITEMS = 15;
const PAGE_TEXT = 6000;
const UA = 'flisk-connectors/1.0 (+https://connectors.flisk.si)';

// An unpaired UTF-16 surrogate: a string holding one cannot be URL-encoded.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const badInput = (message) => Object.assign(new Error(message), { status: 400 });
const upstream = (message) => Object.assign(new Error(message), { status: 502 });

// An upstream body is read as a stream with a running byte count. Past `limit` the reader is cancelled and the answer is a
// 502, so a huge body is never buffered whole (a cut-off page would look like a normal 200).
async function readCapped(r, limit) {
  const reader = r.body?.getReader?.();
  if (!reader) {
    const text = await r.text().catch(() => '');
    if (new TextEncoder().encode(text).length > limit) throw upstream('upstream too large');
    return text;
  }
  const parts = [];
  let total = 0;
  try {
    for (let c = await reader.read(); !c.done; c = await reader.read()) {
      total += c.value.byteLength;
      if (total > limit) break;
      parts.push(c.value);
    }
  } catch {
    return ''; // a body that breaks off is read as empty, as text().catch(() => '') did
  }
  if (total > limit) {
    await reader.cancel().catch(() => {});
    throw upstream('upstream too large');
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// Only an https base from platform env is used (never a plain http value, never a secret).
function base(env) {
  const v = env && typeof env.SEARCH_URL === 'string' ? env.SEARCH_URL : '';
  return /^https:\/\/[^\s]+$/.test(v) ? v.replace(/\/+$/, '') : SEARCH_URL;
}

// A lone UTF-16 surrogate (half of an emoji) is not text: encodeURIComponent throws on it. The 200-unit cut can leave one,
// so lone surrogates go before and after the cut.
const LONE_SURROGATES = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const cleanQuery = (q) => String(q ?? '')
  .replace(LONE_SURROGATES, '')
  .replace(/[\u0000-\u001f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, MAX_QUERY)
  .replace(LONE_SURROGATES, '')
  .trim();

// Plain text from a snippet that may hold HTML: tags are removed until none are left, entities are decoded in ONE pass
// (so "&amp;lt;" stays "&lt;"), and any angle bracket that is left is dropped.
const ENTITIES = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", nbsp: '\u00a0' };
// One pattern for every entity the readers decode, numeric ones included, so search snippets and read pages agree.
const ENTITY_RE = /&(amp|quot|lt|gt|apos|nbsp|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/g;
const decodeEntity = (whole, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
};
export const text = (s, n) => {
  let t = String(s ?? '');
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.split("<").map((part, i) => (!i ? part : /^[\s\d=-]/.test(part) ? "<" + part : part.slice(part.indexOf(">") + 1))).join("");
  }
  return t.replace(ENTITY_RE, decodeEntity).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
};

// Only http(s) links, so a result can never become a javascript: link on the page.
export const safeUrl = (u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : '';
  } catch {
    return '';
  }
};

// "https://www.x.com/a/?utm=1#top" and "http://x.com/a" are the same page.
const sameUrl = (u) => String(u).toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
const dedupe = (rows) => {
  const seen = new Set();
  return rows.filter((r) => {
    const k = sameUrl(r.url);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

// search.flisk.si over JSON-RPC tools/call (one POST, JSON or a single SSE data line).
async function searchMcp(q, { fetch, env }) {
  let res;
  try {
    res = await fetch(`${base(env)}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': UA },
      redirect: 'manual',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_web', arguments: { q } } }),
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
  } catch {
    throw upstream('search.flisk.si could not search just now');
  }
  if (!res.ok) throw upstream(`search.flisk.si answered ${res.status}`);
  const raw = await readCapped(res, JSON_LIMIT);
  let j = null;
  try {
    j = JSON.parse(raw);
  } catch {
    try {
      j = JSON.parse(raw.split('\n').find((l) => l.startsWith('data:')).slice(5));
    } catch {
      throw upstream('search.flisk.si gave an unreadable answer');
    }
  }
  const out = j?.result;
  if (!out) throw upstream(text(j?.error?.message, 100) || 'search.flisk.si gave no result');
  // A notice from the service ("nothing found") is an empty answer, not an error.
  if (out.isError) return [];
  let data = out.structuredContent;
  if (!data) {
    try {
      data = JSON.parse((out.content || []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n'));
    } catch {
      data = null;
    }
  }
  const found = Array.isArray(data?.results) ? data.results : [];
  // Search marks the pages of places that Flisk trusts (ADR 0174). Next to one, a product that Ranker matched by its exact name counts too.
  const anyTrusted = found.some((x) => x?.trusted === true);
  const isTrusted = (x) => anyTrusted && (x?.trusted === true || x?.source === 'ranker');
  const rows = found
    .map((x) => ({ title: text(x?.title, 120), url: safeUrl(x?.url), snippet: text(x?.snippet, 300), source: 'search.flisk.si', ...(isTrusted(x) ? { trusted: true } : {}) }))
    .filter((x) => x.url && x.title);
  return dedupe(rows).slice(0, MAX_RESULTS);
}

// search: {query} -> {results: [{title, url, snippet, source}]}, best first. Empty results is a normal answer.
export async function search(args, { fetch, env }) {
  if (typeof args.query !== 'string' || !cleanQuery(args.query)) throw badInput('query needs words to look for');
  return { results: await searchMcp(cleanQuery(args.query), { fetch, env }) };
}

// ---- lookup: Wikipedia opening paragraphs for a plain question ----
const FILLER = new Set(`a an the this that these those it its is are was were be been am do does did has have had can could
should would will shall may might must and or but not no yes yeah ok okay please thanks thank you your me my we our i they them he
she his her of in on at to for from with about by as than then so too very really just also some any all more most
what which who whom whose when where why how much many tell say explain describe give show know think
best better good bad great worst worse favourite favorite greatest top right wrong true false ever
що таке це як який яка які хто де коли чому або і та й`.split(/\s+/));
const words = (s) => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'+#.-]*/gu) || [];

// The search words for a question: its subject without the filler. '' means there is nothing to look up.
export function searchWords(task) {
  const kept = words(String(task ?? '').slice(0, 300)).map((w) => w.replace(/[.'-]+$/, '')).filter((w) => w.length > 1 && !FILLER.has(w));
  return [...new Set(kept)].slice(0, 8).join(' ');
}

// A found page is a source only if the question names it: every word of its title is in the question (the part in
// brackets, as in "Inception (soundtrack)", aside).
export function related(title, task) {
  const asked = new Set(words(task));
  const named = words(String(title ?? '').replace(/\s*\([^)]*\)\s*$/, '')).filter((w) => w.length > 1 && !FILLER.has(w));
  return named.length > 0 && named.every((w) => asked.has(w));
}

// And the page has to be about the question, not only named in it: when the title leaves two or more of the question's
// subject words uncovered, one of those must be in the text.
export function about(page, task) {
  const inTitle = new Set(words(page?.title));
  const rest = searchWords(task).split(' ').filter((w) => w && !inTitle.has(w));
  const low = String(page?.text ?? '').toLowerCase();
  return rest.length < 2 || rest.some((w) => low.includes(w));
}

// Which Wikipedia: Ukrainian for a question in Ukrainian or other Cyrillic, English otherwise.
export const wikiFor = (task) => (/[Ѐ-ӿ]/.test(String(task ?? '')) ? 'uk' : 'en');

// lookup: {query, lang?} -> [{title, url, text}], best first, at most 2. A failed Wikipedia is an upstream error (502);
// no related page is an empty list.
export async function lookup(args, { fetch }) {
  const query = typeof args.query === 'string' ? args.query.slice(0, 300) : '';
  if (!query.trim()) throw badInput('query needs words to look for');
  const lang = args.lang === undefined ? wikiFor(query) : args.lang;
  if (typeof lang !== 'string' || (lang !== 'en' && lang !== 'uk')) throw badInput('lang must be en or uk');
  const q = searchWords(query);
  if (!q) return [];
  const u = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  const params = { action: 'query', generator: 'search', gsrsearch: q, gsrlimit: '4', prop: 'extracts|info', exintro: '1', explaintext: '1', exlimit: '4', exchars: '700', inprop: 'url', format: 'json' };
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  let r;
  try {
    r = await fetch(u.toString(), { headers: { 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
  } catch {
    throw upstream('Wikipedia did not answer');
  }
  if (!r.ok) throw upstream(`Wikipedia answered ${r.status}`);
  const pages = Object.values((await r.json().catch(() => null))?.query?.pages || {});
  return pages
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .filter((p) => p?.title && p?.extract && p?.fullurl && related(p.title, query) && about({ title: p.title, text: p.extract }, query))
    .slice(0, 2)
    .map((p) => ({ title: String(p.title), url: String(p.fullurl), text: String(p.extract).replace(/\s+/g, ' ').trim().slice(0, 700) }));
}

// ---- mentions: where a name is written about ----
// {name} -> [{title, url, text}], at most 10. Only results that really contain the name are kept. A source that fails is
// skipped; when all four fail it is an upstream error (502).
export async function mentions(args, { fetch }) {
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  if (name.length < 3 || name.length > 120) throw badInput('name must be 3 to 120 characters');
  // A lone UTF-16 surrogate cannot be URL-encoded (encodeURIComponent throws URIError): the caller's bad input, a 400.
  if (LONE_SURROGATE.test(name)) throw badInput('name is not valid text');
  const low = name.toLowerCase();
  const has = (...f) => f.some((x) => String(x ?? '').toLowerCase().includes(low));
  const q = encodeURIComponent(name);
  const get = async (url) => {
    let r;
    try {
      r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
    } catch {
      return null;
    }
    // An oversized answer is not skipped: readCapped throws, so the whole answer is a 502 "upstream too large".
    return r.ok ? parseJson(await readCapped(r, JSON_LIMIT)) : null;
  };
  const clip = (x) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const plain = (x) => String(x ?? '').split("<").map((part, i) => (!i ? part : /^[\s\d=-]/.test(part) ? "<" + part : part.slice(part.indexOf(">") + 1))).join("");
  const [hn, gh, npm, wiki] = await Promise.all([
    get(`https://hn.algolia.com/api/v1/search?query=%22${q}%22&tags=story&hitsPerPage=10`),
    get(`https://api.github.com/search/repositories?q=%22${q}%22+in:readme,description&per_page=10`),
    get(`https://registry.npmjs.org/-/v1/search?text=${q}&size=10`),
    get(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=%22${q}%22&srlimit=5&format=json`),
  ]);
  if ([hn, gh, npm, wiki].every((x) => x === null)) throw upstream('no mention source answered');
  const out = [];
  for (const h of hn?.hits || []) if (has(h.title, h.url, h.story_text)) out.push({ title: `Hacker News: ${clip(h.title)}`, url: `https://news.ycombinator.com/item?id=${h.objectID}`, text: `${h.points ?? 0} points, ${h.num_comments ?? 0} comments${h.url ? `, links to ${h.url}` : ''}` });
  for (const g of gh?.items || []) if (has(g.description, g.homepage)) out.push({ title: `GitHub: ${g.full_name}`, url: g.html_url, text: clip(g.description) || 'repository that mentions it' });
  for (const o of npm?.objects || []) {
    const k = o.package || {};
    if (has(k.name, k.description, k.links?.homepage, k.links?.repository, ...(k.keywords || []))) out.push({ title: `npm: ${k.name}`, url: k.links?.npm || `https://www.npmjs.com/package/${k.name}`, text: clip(k.description) });
  }
  for (const w of wiki?.query?.search || []) if (has(w.title, plain(w.snippet))) out.push({ title: `Wikipedia: ${w.title}`, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(w.title.replace(/ /g, '_'))}`, text: text(w.snippet, 240) });
  return out.slice(0, 10);
}

// ---- read: a public page or feed, as text ----
// Hosts that point inside a network: loopback, private and link-local IPv4 ranges, IPv6 literals, and local names.
const isPrivateIPv4 = (host) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(host);
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19));
};

export const isPrivateHost = (raw) => {
  // A fully qualified name ends in one dot ("localhost."), which resolves the same as "localhost": check it without that dot.
  const host = raw.replace(/\.$/, '');
  if (/^\[/.test(host) || /^(localhost$|.*\.(localhost|local|internal)$)/.test(host)) return true;
  return isPrivateIPv4(host);
};

// An IPv6 text address as eight 16-bit groups, or null when it is not one. A dotted IPv4 tail becomes two groups.
const ipv6Groups = (a) => {
  const tail = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  let text = a;
  if (tail) {
    const p = tail[1].split('.').map(Number);
    if (p.some((n) => n > 255)) return null;
    text = `${a.slice(0, tail.index + 1)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  if (!/^[0-9a-f:]+$/.test(text)) return null;
  const side = (s) => {
    if (s === '') return [];
    const gs = s.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : null));
    return gs.includes(null) ? null : gs;
  };
  const halves = text.split('::');
  if (halves.length > 2) return null;
  if (halves.length === 2) {
    const [l, r] = [side(halves[0]), side(halves[1])];
    if (!l || !r || 8 - l.length - r.length < 1) return null;
    return [...l, ...new Array(8 - l.length - r.length).fill(0), ...r];
  }
  const g = side(text);
  return g && g.length === 8 ? g : null;
};

// An address a name resolved to. Anything that is not a plain IPv4 or IPv6 address is refused. An IPv6 address that
// carries an IPv4 address (mapped, SIIT, compatible, NAT64, 6to4) is private exactly when that IPv4 address is.
export const isPrivateAddress = (ip) => {
  const a = String(ip ?? '').trim().toLowerCase();
  if (a.includes(':')) {
    const g = ipv6Groups(a);
    if (!g) return true;
    const embedded = () => isPrivateIPv4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    const head = (n) => g.slice(0, n).every((x) => x === 0);
    if (head(5) && g[5] === 0xffff) return embedded();                         // ::ffff:0:0/96 mapped
    if (head(4) && g[4] === 0xffff && g[5] === 0) return embedded();          // ::ffff:0:0:0/96 SIIT (IPv4-translated)
    if (head(6)) return embedded();                                            // ::/96 compatible, ::, ::1
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;          // 64:ff9b:1::/48 local-use NAT64
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return embedded(); // 64:ff9b::/96 NAT64
    if (g[0] === 0x2002) return isPrivateIPv4(`${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`); // 2002::/16 6to4
    return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00; // unique local, link-local, multicast
  }
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(a) ? isPrivateIPv4(a) : true;
};

// Public DNS over HTTPS (Cloudflare's resolver): the A and AAAA answers for a name. A failure is thrown, never guessed.
const DOH = 'https://cloudflare-dns.com/dns-query';
export async function dohLookup(name, fetch) {
  const ask = async (type) => {
    const r = await fetch(`${DOH}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: 'application/dns-json' }, redirect: 'manual', signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
    if (!r.ok) throw new Error(`dns ${type} ${r.status}`);
    const j = await r.json();
    const want = type === 'A' ? 1 : 28;
    return (Array.isArray(j?.Answer) ? j.Answer : []).filter((x) => x?.type === want).map((x) => String(x.data));
  };
  const [v4, v6] = await Promise.all([ask('A'), ask('AAAA')]);
  return [...v4, ...v6];
}

// A web address the connector may fetch: http(s), not a private name or literal address. A public-looking name is
// resolved first and refused when ANY address it has is private (a name can point at 127.0.0.1). Unresolvable is a 502.
async function publicWebUrl(u, { fetch, resolve }) {
  if (!/^https?:$/.test(u.protocol) || isPrivateHost(u.hostname)) return false;
  const host = u.hostname.replace(/\.$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  let addrs;
  try {
    addrs = await resolve(host, fetch);
  } catch {
    throw upstream(`could not resolve ${u.hostname}`);
  }
  if (!Array.isArray(addrs) || !addrs.length) throw upstream(`could not resolve ${u.hostname}`);
  return addrs.every((a) => !isPrivateAddress(a));
}

// The [start, end) spans of each opener that has its closer after it, found in one linear pass. A lazy
// `<tag>[\s\S]*?</tag>` regex restarts at every opener and scans to the end of the body when the closer is missing, so
// n unclosed openers cost O(n^2). Here a closer is searched for once per name: when a name has no closer after one
// opener, no later opener of that name has one either, so that name is dropped from then on.
// closeFor(key) gives the closing-tag pattern for the opener's key (its lowercased first group, or '').
function closedSpans(s, openSource, closeFor) {
  const open = new RegExp(openSource, 'gi');
  const missing = new Set();
  const spans = [];
  let m;
  while ((m = open.exec(s))) {
    const key = m[1] ? m[1].toLowerCase() : '';
    if (missing.has(key)) continue;
    const close = new RegExp(closeFor(key), 'gi');
    close.lastIndex = open.lastIndex;
    const c = close.exec(s);
    if (!c) {
      missing.add(key);
      continue;
    }
    spans.push({ start: m.index, end: c.index + c[0].length, innerStart: open.lastIndex, innerEnd: c.index });
    open.lastIndex = c.index + c[0].length;
  }
  return spans;
}

// Removes every script, style and noscript block (an unclosed one stays, as its text).
const stripBlocks = (s) => {
  let out = '';
  let last = 0;
  for (const sp of closedSpans(s, '<(script|style|noscript)', (k) => `<\\/${k}>`)) {
    out += `${s.slice(last, sp.start)} `;
    last = sp.end;
  }
  return out + s.slice(last);
};

// Removes tags the way /<[^>]+>/g does (a '<' right before a '>' stays), in one pass: a '<' with no '>' after it
// ends the scan, since no later '<' has one either.
const stripTags = (s) => {
  let out = '';
  let i = 0;
  for (;;) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    const gt = s.indexOf('>', lt + 1);
    if (gt < 0) break;
    if (gt === lt + 1) {
      out += s.slice(i, lt + 1);
      i = lt + 1;
      continue;
    }
    out += s.slice(i, lt);
    i = gt + 1;
  }
  return out + s.slice(i);
};

// The text of the first <name ...>...</name> in s, or null. Same answer as /<name[^>]*>([\s\S]*?)<\/name>/i, in linear
// time: when the first opener cannot match (no '>' after it, or no closer after its '>'), no later one can either.
const elementText = (s, name) => {
  const m = new RegExp(`<${name}`, 'i').exec(s);
  if (!m) return null;
  const gt = s.indexOf('>', m.index + m[0].length);
  if (gt < 0) return null;
  const close = new RegExp(`<\\/${name}>`, 'gi');
  close.lastIndex = gt + 1;
  const c = close.exec(s);
  return c ? s.slice(gt + 1, c.index) : null;
};

// The href of the first <link> tag that has one, as /<link[^>]*href="([^"]+)"/i reads it. Within a tag the last
// usable href="..." wins (the regex is greedy), and each tag's text is scanned once, so this stays linear.
const linkHref = (x) => {
  const open = /<link/gi;
  let m;
  while ((m = open.exec(x))) {
    const gt0 = x.indexOf('>', m.index + 5);
    const gt = gt0 < 0 ? x.length : gt0;
    let hit;
    for (let p = x.indexOf('href="', m.index + 5); p >= 0 && p < gt; p = x.indexOf('href="', p + 1)) {
      const q = x.indexOf('"', p + 6);
      if (q > p + 6) hit = x.slice(p + 6, q);
    }
    if (hit !== undefined) return hit;
    open.lastIndex = gt;
  }
  return undefined;
};

const decodeXml = (t) => {
  let s = '';
  let last = 0;
  for (const sp of closedSpans(t, '<!\\[CDATA\\[', () => '\\]\\]>')) {
    s += t.slice(last, sp.start) + t.slice(sp.innerStart, sp.innerEnd);
    last = sp.end;
  }
  return stripTags(s + t.slice(last)).replace(ENTITY_RE, decodeEntity).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
};

// {url} -> {url, host, items: [{title, link}], text}. Every redirect hop is checked, by name and by the addresses the
// name resolves to: a public page cannot send the connector to a private address, even through a public-looking name.
export async function read(args, { fetch, resolve = dohLookup }) {
  let u;
  try {
    u = new URL(typeof args.url === 'string' ? args.url : '');
  } catch {
    throw badInput('url must be a web address');
  }
  if (!(await publicWebUrl(u, { fetch, resolve }))) throw badInput('only public http(s) addresses');
  let r = null;
  for (let hop = 0; ; hop++) {
    try {
      r = await fetch(u.href, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; FliskConnectors/1.0)', accept: '*/*' }, redirect: 'manual', signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
    } catch {
      throw upstream(`could not reach ${u.hostname}`);
    }
    const next = r.status >= 300 && r.status < 400 ? r.headers?.get?.('location') : null;
    if (!next) break;
    if (hop === 4) throw upstream(`${u.hostname} redirected too many times`);
    let to;
    try {
      to = new URL(next, u);
    } catch {
      throw badInput('that page sent the request to a bad address');
    }
    if (!(await publicWebUrl(to, { fetch, resolve }))) throw badInput('that page sent the request to a private address');
    u = to;
  }
  if (!r.ok) throw upstream(`${u.hostname} answered ${r.status}`);
  const body = await readCapped(r, PAGE_LIMIT);
  const items = closedSpans(body, '<(item|entry)\\b', (k) => `<\\/${k}>`).slice(0, FEED_ITEMS).map((sp) => {
    const x = body.slice(sp.start, sp.end);
    const title = decodeXml(elementText(x, 'title') ?? '');
    const link = decodeXml(elementText(x, 'link') ?? '') || linkHref(x) || '';
    return title ? { title, link: safeUrl(link) } : null;
  }).filter(Boolean);
  const pageText = items.length ? '' : decodeXml(stripBlocks(body)).slice(0, PAGE_TEXT);
  if (!items.length && !pageText) throw upstream(`${u.hostname} gave an empty page`);
  return { url: u.href, host: u.hostname, items, text: pageText };
}

// The gateway calls this. action is the catalog id; anything else is refused.
export async function call({ action, args, env, fetch: fetchImpl, resolve = dohLookup }) {
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { fetch: fetchImpl, env: env || {}, resolve };
  if (action === 'search') return search(input, ctx);
  if (action === 'lookup') return lookup(input, ctx);
  if (action === 'mentions') return mentions(input, ctx);
  if (action === 'read') return read(input, ctx);
  throw badInput(`unknown web-search action: ${action}`);
}
