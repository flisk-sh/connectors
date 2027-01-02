// gel:shared ethics/ethics.js 31fb83ff
// The ethics check (flisk-sh/connectors ADR 0174): is this from a place that we trust? The list is ethics/rules.json there, served at RULES_URL.
// Pure, except loadRules. Its tests are in flisk-sh/connectors (client/ethics.test.js) and tests/ethics-gate.test.mjs of flisk-sh/gel.
// Three answers. 'trusted': a person put the place on the list. 'blocked': a person took it off for good. 'unknown': everything else.
// A door may keep a trusted thing 'unknown' for reasons of its own (a weak title, a new repository); it never turns a blocked one into anything else.
//
//   judge('https://nodejs.org/en', rules)       a page
//   judge('github:owner/repo', rules)           a GitHub project or account
//   judge('archive:nasa', rules)                a collection of the Internet Archive
//   sift(results, rules)                        web results: trusted first, unknown below, blocked gone
//   await loadRules(fetch, copy)                the live list, or the last one that could be read, or `copy`

export const RULES_URL = 'https://connectors.flisk.si/ethics/rules.json';
const LISTS = ['domains', 'archive', 'github'];
const KEEP_MS = 5 * 60_000;
const TIMEOUT_MS = 1500;

const isList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '');
/** Is this a list that judge() can use? An answer that is not one is treated like no answer. */
export const isRules = (r) => r?.version === 1 && isList(r.anybody) && [r.trusted, r.blocked].every((side) => side && LISTS.every((k) => isList(side[k])));

const domainIn = (list, host) => list.some((name) => host === name || host.endsWith(`.${name}`));
// 'a.b' is the host and everything under it, '*.a.b' only what is under it, 'a.b/c' only that part of the site.
function openToAnybody(list, host, path) {
  return list.some((entry) => {
    if (entry.startsWith('*.')) return host.endsWith(entry.slice(1));
    const slash = entry.indexOf('/');
    if (slash < 0) return domainIn([entry], host);
    const part = entry.slice(slash);
    return host === entry.slice(0, slash) && (path === part || path.startsWith(`${part}/`));
  });
}

// An account covers its projects.
const githubIn = (list, name) => list.some((entry) => name === entry.toLowerCase() || name.startsWith(`${entry.toLowerCase()}/`));

// Everybody can have a page on GitHub, so an address there is judged by its account and never by the domain. The same account is also behind
// its files, its downloads and the API, and "%61cme" in an address is "acme" to GitHub.
const GITHUB = ['github.com', 'www.github.com', 'raw.githubusercontent.com', 'gist.github.com', 'gist.githubusercontent.com', 'codeload.github.com', 'api.github.com', 'media.githubusercontent.com'];
const BEFORE_THE_ACCOUNT = { 'github.com': ['orgs', 'users', 'sponsors'], 'www.github.com': ['orgs', 'users', 'sponsors'], 'api.github.com': ['repos', 'users', 'orgs'], 'media.githubusercontent.com': ['media'] };
const decoded = (part) => { try { return decodeURIComponent(part); } catch { return part; } };
function githubName(host, path) {
  if (host.endsWith('.github.io')) return host.slice(0, -'.github.io'.length);
  if (!GITHUB.includes(host)) return null;
  const parts = path.split('/').filter(Boolean).map(decoded);
  const isInside = BEFORE_THE_ACCOUNT[host]?.includes(parts[0]?.toLowerCase());
  const [owner = '', repo = ''] = isInside ? parts.slice(1) : parts;
  const hasRepo = !host.startsWith('gist.') && !(isInside && !['repos', 'media'].includes(parts[0].toLowerCase()));
  return `${owner}/${hasRepo ? repo.replace(/\.git$/, '') : ''}`.replace(/\/$/, '').toLowerCase();
}

// A copy of a page is that page: an archive or a file service in front of a blocked place is stopped too. A copy is never trusted for it.
const JSDELIVR = ['cdn.jsdelivr.net', 'fastly.jsdelivr.net', 'gcore.jsdelivr.net'];
function copyOf(url) {
  const host = url.hostname.replace(/\.$/, '');
  if (JSDELIVR.includes(host)) {
    const [kind, owner, repo] = url.pathname.split('/').filter(Boolean).map(decoded);
    return kind?.toLowerCase() === 'gh' && owner && repo ? `github:${owner}/${repo.split('@')[0].replace(/\.git$/, '')}` : null;
  }
  const kept = host === 'web.archive.org' && /^\/web\/[^/]+\/(.+)$/.exec(url.pathname)?.[1];
  if (!kept) return null;
  const address = /^https?%3a/i.test(kept) ? decoded(kept) : kept + url.search;
  return /^https?:/i.test(address) ? address.replace(/^(https?):\/*/i, '$1://') : `http://${address}`;
}

const answer = (name, side, has) => (has(side('blocked'), name) ? 'blocked' : has(side('trusted'), name) ? 'trusted' : 'unknown');
const exactly = (list, name) => list.includes(name);

/** 'trusted', 'unknown' or 'blocked'. What cannot be read is 'unknown'. */
export function judge(thing, rules) {
  const text = String(thing ?? '').trim();
  const [, kind, name] = /^(github|archive):(.+)$/i.exec(text) || [];
  if (kind?.toLowerCase() === 'github') return answer(name.toLowerCase(), (s) => rules[s].github, githubIn);
  if (kind) return answer(name, (s) => rules[s].archive, exactly);
  if (!URL.canParse(text)) return 'unknown';
  const url = new URL(text);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'unknown';
  const host = url.hostname.replace(/\.$/, '');
  if (domainIn(rules.blocked.domains, host)) return 'blocked';
  const copied = copyOf(url);
  if (copied && judge(copied, rules) === 'blocked') return 'blocked';
  const github = githubName(host, url.pathname);
  if (github !== null) return github ? answer(github, (s) => rules[s].github, githubIn) : 'unknown';
  if (openToAnybody(rules.anybody, host, url.pathname.toLowerCase())) return 'unknown';
  return domainIn(rules.trusted.domains, host) ? 'trusted' : 'unknown';
}

/** Web results in the order a page shows them. The order inside trusted and inside unknown stays as it was. */
export function sift(results, rules, addressOf = (r) => r.url) {
  const judged = results.map((r) => [judge(addressOf(r), rules), r]);
  return ['trusted', 'unknown'].flatMap((want) => judged.filter(([is]) => is === want).map(([, r]) => r));
}

let kept = null; // { rules, at }: the last list that could be read, in this isolate
/** Never throws and never answers without a list: `copy` is the ethics/rules.json that the site was deployed with. */
export async function loadRules(fetchImpl, copy, { now = Date.now, url = RULES_URL } = {}) {
  if (kept && now() - kept.at < KEEP_MS) return kept.rules;
  let rules = null;
  try {
    const r = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = r.ok ? await r.json() : null;
    if (isRules(body)) rules = body;
  } catch { /* the last list is used */ }
  kept = { rules: rules ?? kept?.rules ?? copy, at: now() };
  return kept.rules;
}
export const forgetRules = () => { kept = null; };
