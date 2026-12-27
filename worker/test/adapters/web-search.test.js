// The web-search adapter with a stubbed fetch: search (mcp and local), lookup, mentions, read (SSRF and redirects).
// Ported cases from chat's test/search-cache.test.js, test/lookup.test.js and the widget reader rules (ADR 0108).
import { describe, expect, test } from 'bun:test';
import {
  bm25Rank, call, cacheSeconds, cacheTopic, isPrivateAddress, isPrivateHost, parseDuckDuckGo, relevant, titled,
} from '../../src/adapters/web-search.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html' } });
const hostOf = (url) => new URL(String(url)).host;
// A public DNS answer for every name the read tests use (the real lookup is DNS over HTTPS, which tests never reach).
const publicDns = async () => ["93.184.216.34"];

// The fake internet for the local backend: one answer per host. Anything else answers 500.
function internet(overrides = {}) {
  return async (url) => {
    const u = new URL(String(url));
    if (overrides[u.host]) return overrides[u.host](u);
    if (u.host === 'hn.algolia.com') return json({ hits: [{ title: 'Bun 1.3 released', url: 'https://bun.sh/blog/bun-v1.3', points: 900, num_comments: 300, objectID: '1' }] });
    if (u.host === 'api.github.com' && u.pathname.endsWith('/releases/latest')) return json({ name: 'Bun v1.3.2', tag_name: 'bun-v1.3.2', html_url: 'https://github.com/oven-sh/bun/releases/tag/bun-v1.3.2', published_at: '2026-11-10T10:00:00Z', body: 'Faster installs.' });
    if (u.host === 'api.github.com') return json({ items: [{ full_name: 'oven-sh/bun', html_url: 'https://github.com/oven-sh/bun', description: 'Bun runtime', stargazers_count: 80000 }] });
    if (u.host === 'en.wikipedia.org' && u.pathname.startsWith('/api/rest_v1/page/summary/')) return json({ extract: 'Bun is a JavaScript runtime.' });
    if (u.host === 'en.wikipedia.org') return json({ query: { search: [{ title: 'Bun (software)', snippet: 'Bun is a JavaScript runtime' }] } });
    if (u.host === 'api.stackexchange.com') return json({ items: [] });
    if (u.host === 'export.arxiv.org') return html('<feed></feed>');
    if (u.host === 'html.duckduckgo.com') return html('<html></html>');
    return html('blocked', 500);
  };
}

// A cache with the two methods the adapter uses (match, put), keyed by URL.
const memoryCache = () => {
  const m = new Map();
  return {
    m,
    match: async (req) => (m.has(req.url) ? new Response(m.get(req.url)) : undefined),
    put: async (req, res) => { m.set(req.url, await res.text()); },
  };
};

describe('search through search.flisk.si (default backend)', () => {
  const mcpAnswer = (results) => json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results } } });

  test('a search posts tools/call search_web and returns the deduplicated results', async () => {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return mcpAnswer([
        { title: 'Bun 1.3', url: 'https://bun.sh/blog/bun-v1.3', snippet: 'Bun is fast' },
        { title: 'Bun 1.3 again', url: 'https://www.bun.sh/blog/bun-v1.3/', snippet: 'same page' },
      ]);
    };
    const out = await call({ action: 'search', args: { query: 'bun release' }, env: {}, fetch });
    expect(out.results).toEqual([{ title: 'Bun 1.3', url: 'https://bun.sh/blog/bun-v1.3', snippet: 'Bun is fast', source: 'search.flisk.si' }]);
    expect(calls[0].url).toBe('https://search.flisk.si/mcp');
    expect(calls[0].init.redirect).toBe('manual');
    expect(JSON.parse(calls[0].init.body)).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_web', arguments: { q: 'bun release' } } });
  });

  test('an answer sent as one server-sent event line is read too', async () => {
    const fetch = async () => new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: { results: [{ title: 'Bun', url: 'https://bun.sh/', snippet: 'runtime' }] } } })}\n`, { status: 200 });
    const out = await call({ action: 'search', args: { query: 'bun' }, env: {}, fetch });
    expect(out.results.map((r) => r.url)).toEqual(['https://bun.sh/']);
  });

  test('a notice from the service is an empty answer, not an error', async () => {
    const fetch = async () => json({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'nothing found' }] } });
    expect(await call({ action: 'search', args: { query: 'zzqx' }, env: {}, fetch })).toEqual({ results: [] });
  });

  test('an upstream error is a 502', async () => {
    const fetch = async () => new Response('down', { status: 500 });
    await expect(call({ action: 'search', args: { query: 'bun' }, env: {}, fetch })).rejects.toMatchObject({ status: 502 });
  });

  test('a network failure is a 502', async () => {
    const fetch = async () => { throw new Error('reset'); };
    await expect(call({ action: 'search', args: { query: 'bun' }, env: {}, fetch })).rejects.toMatchObject({ status: 502 });
  });

  test('an answer with no result is a 502', async () => {
    const fetch = async () => json({ jsonrpc: '2.0', id: 1, error: { message: 'bad tool' } });
    await expect(call({ action: 'search', args: { query: 'bun' }, env: {}, fetch })).rejects.toMatchObject({ status: 502 });
  });

  test('SEARCH_URL is used only when it is https', async () => {
    const seen = [];
    const fetch = async (url) => { seen.push(String(url)); return mcpAnswer([]); };
    await call({ action: 'search', args: { query: 'bun' }, env: { SEARCH_URL: 'https://search.staging.example/' }, fetch });
    await call({ action: 'search', args: { query: 'bun' }, env: { SEARCH_URL: 'http://evil.example' }, fetch });
    expect(seen).toEqual(['https://search.staging.example/mcp', 'https://search.flisk.si/mcp']);
  });

  test('an empty query is a 400 and nothing is sent', async () => {
    const seen = [];
    const fetch = async () => { seen.push(1); return mcpAnswer([]); };
    await expect(call({ action: 'search', args: { query: '   ' }, env: {}, fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'search', args: { query: 42 }, env: {}, fetch })).rejects.toMatchObject({ status: 400 });
    expect(seen.length).toBe(0);
  });
});

describe('search through the local fan-out (WEB_SEARCH_BACKEND=local)', () => {
  const local = { WEB_SEARCH_BACKEND: 'local' };

  test('every source is asked, the best results come back ranked, with their source', async () => {
    const out = await call({ action: 'search', args: { query: 'latest bun release' }, env: local, fetch: internet() });
    expect(out.results.length).toBeGreaterThan(0);
    expect(out.results.some((r) => r.source === 'github')).toBe(true);
    expect(out.results.some((r) => r.source === 'hackernews')).toBe(true);
    expect(out.results.every((r) => r.url.startsWith('https://') && r.title)).toBe(true);
  });

  test('the same question again is served from the cache, with no upstream call', async () => {
    const cache = memoryCache();
    const first = await call({ action: 'search', args: { query: 'latest bun release' }, env: local, fetch: internet(), cache });
    expect(first.cached).toBeUndefined();
    expect(cache.m.size).toBe(1);
    let calls = 0;
    const second = await call({ action: 'search', args: { query: 'latest bun release' }, env: local, fetch: async (u, i) => { calls++; return internet()(u, i); }, cache });
    expect(second.cached).toBe(true);
    expect(calls).toBe(0);
  });

  test('a rate-limited source is a failure: the partial answer is not cached', async () => {
    const cache = memoryCache();
    const out = await call({ action: 'search', args: { query: 'latest bun release' }, env: local, fetch: internet({ 'hn.algolia.com': () => json({}, 429) }), cache });
    expect(out.results.length).toBeGreaterThan(0);
    expect(cache.m.size).toBe(0);
  });

  test('DuckDuckGo bot challenge (202) is a failure, not "no results"', async () => {
    const cache = memoryCache();
    const out = await call({ action: 'search', args: { query: 'latest bun release' }, env: local, fetch: internet({ 'html.duckduckgo.com': () => html('challenge', 202) }), cache });
    expect(out.results.length).toBeGreaterThan(0);
    expect(cache.m.size).toBe(0);
  });

  test('every outbound request of the local backend carries a user-agent (Wikipedia, GitHub, StackExchange answer 403 without one)', async () => {
    const seen = [];
    const base = internet();
    const fetch = async (url, init) => {
      seen.push({ url: String(url), ua: new Headers(init?.headers).get('user-agent') });
      return base(url, init);
    };
    await call({ action: 'search', args: { query: 'latest bun release' }, env: local, fetch });
    const hosts = new Set(seen.map((s) => new URL(s.url).host));
    expect(hosts.has('en.wikipedia.org')).toBe(true);
    expect(hosts.has('api.github.com')).toBe(true);
    expect(hosts.has('api.stackexchange.com')).toBe(true);
    expect(hosts.has('export.arxiv.org')).toBe(true);
    for (const s of seen) expect(s.ua, s.url).toBeTruthy();
  });

  test('local search drops a lone surrogate left by the 200-character cut, so every source still runs', async () => {
    const seen = new Set();
    const base = internet();
    const fetch = async (url, init) => {
      seen.add(new URL(String(url)).host);
      return base(url, init);
    };
    const out = await call({ action: 'search', args: { query: 'a'.repeat(199) + '\u{1F980}' }, env: local, fetch });
    expect(Array.isArray(out.results)).toBe(true);
    for (const host of ['en.wikipedia.org', 'hn.algolia.com', 'api.github.com', 'api.stackexchange.com', 'export.arxiv.org', 'html.duckduckgo.com']) {
      expect(seen.has(host), host).toBe(true);
    }
  });

  test('when every source fails the answer is a 502', async () => {
    const fetch = async () => html('down', 500);
    await expect(call({ action: 'search', args: { query: 'bun release' }, env: local, fetch })).rejects.toMatchObject({ status: 502 });
  });

  test('a question nothing answers is an empty list, not an error', async () => {
    const fetch = internet({ 'en.wikipedia.org': () => json({}) , 'hn.algolia.com': () => json({ hits: [] }) });
    const out = await call({ action: 'search', args: { query: 'zzqx plorb' }, env: local, fetch });
    expect(out.results).toEqual([]);
  });
});

describe('ranking, relevance and the DuckDuckGo parser', () => {
  test('bm25 puts the page whose title holds the question first, and drops a page with no question word', () => {
    const ranked = bm25Rank('bun release', [
      { title: 'Cooking pasta', snippet: 'boil water', source: 'arxiv' },
      { title: 'Bun release notes', snippet: 'new bun version', source: 'github' },
    ]);
    expect(ranked.map((r) => r.title)).toEqual(['Bun release notes']);
  });

  test('a title must carry a subject word; a snippet must carry most of the question', () => {
    expect(titled('latest bun release', { title: 'Android 17' })).toBe(false);
    expect(titled('latest bun release', { title: 'Bun (software)' })).toBe(true);
    expect(relevant('bun release', { title: 'Bun', snippet: 'a runtime' })).toBe(false);
    expect(relevant('bun release', { title: 'Bun release', snippet: '' })).toBe(true);
  });

  test('DuckDuckGo links are unwrapped, and a javascript: link is dropped', () => {
    const page = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2F&amp;rut=1">Bun &amp; friends</a><a class="result__snippet" href="x">Fast runtime</a>'
      + '<a class="result__a" href="javascript:alert(1)">bad</a>';
    expect(parseDuckDuckGo(page)).toEqual([{ title: 'Bun & friends', url: 'https://bun.sh/', snippet: 'Fast runtime' }]);
  });

  test('the cache lifetime follows how fast the answer goes stale, and word order is part of the key', () => {
    expect(cacheSeconds('latest bun release')).toBe(600);
    expect(cacheSeconds('capital of france')).toBe(86400);
    expect(cacheTopic('convert python to javascript')).not.toBe(cacheTopic('convert javascript to python'));
    expect(cacheTopic('latest bun release').startsWith('fresh|')).toBe(true);
  });
});

describe('lookup (Wikipedia)', () => {
  const page = (index, title, extract) => ({ index, title, extract, fullurl: `https://en.wikipedia.org/wiki/${title.replace(/ /g, '_')}` });
  const wiki = (pages) => async () => json({ query: { pages: Object.fromEntries(pages.map((p, i) => [i, p])) } });
  const Q = 'The Animals - House Of The Rising Sun - best song?';

  test('returns the related pages, best first, and drops the unrelated ones', async () => {
    const urls = [];
    const fetch = async (u, init) => { urls.push(String(u)); return wiki([
      page(3, 'Perfect Days', 'A 2023 film.'),
      page(2, 'The Animals', 'The Animals are an English rock band formed in Newcastle upon Tyne in 1962, known for the song "The House of the Rising Sun".'),
      page(1, 'The House of the Rising Sun', '"The House of the Rising Sun" is an American traditional folk song.'),
    ])(u, init); };
    const out = await call({ action: 'lookup', args: { query: Q }, env: {}, fetch });
    expect(out.map((p) => p.title)).toEqual(['The House of the Rising Sun', 'The Animals']);
    expect(out[0].url).toBe('https://en.wikipedia.org/wiki/The_House_of_the_Rising_Sun');
    expect(hostOf(urls[0])).toBe('en.wikipedia.org');
    expect(new URL(urls[0]).searchParams.get('gsrsearch')).toBe('animals house rising sun song');
  });

  test('a Cyrillic question goes to the Ukrainian Wikipedia; lang can be set', async () => {
    const urls = [];
    const fetch = async (u) => { urls.push(String(u)); return json({}); };
    await call({ action: 'lookup', args: { query: 'що таке борщ' }, env: {}, fetch });
    await call({ action: 'lookup', args: { query: 'what is borscht', lang: 'uk' }, env: {}, fetch });
    expect(hostOf(urls[0])).toBe('uk.wikipedia.org');
    expect(hostOf(urls[1])).toBe('uk.wikipedia.org');
  });

  test('an unknown lang is a 400', async () => {
    await expect(call({ action: 'lookup', args: { query: 'what is borscht', lang: 'fr' }, env: {}, fetch: wiki([]) })).rejects.toMatchObject({ status: 400 });
  });

  test('lookup refuses a lang that is not a string (an array is not en or uk)', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return json({}); };
    await expect(call({ action: 'lookup', args: { query: 'what is borscht', lang: ['uk'] }, env: {}, fetch })).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(0);
  });

  test('a question with no subject words is an empty list and nothing is fetched', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return json({}); };
    expect(await call({ action: 'lookup', args: { query: 'yes ok thanks' }, env: {}, fetch })).toEqual([]);
    expect(calls).toBe(0);
  });

  test('pages that are not related are dropped, so the answer is empty', async () => {
    const out = await call({ action: 'lookup', args: { query: 'is Inception a good movie?' }, env: {}, fetch: wiki([page(1, 'Perfect Days', 'A 2023 film.')]) });
    expect(out).toEqual([]);
  });

  test('an upstream error is a 502, and so is a network failure', async () => {
    await expect(call({ action: 'lookup', args: { query: 'is Inception a good movie?' }, env: {}, fetch: async () => new Response('x', { status: 503 }) })).rejects.toMatchObject({ status: 502 });
    await expect(call({ action: 'lookup', args: { query: 'is Inception a good movie?' }, env: {}, fetch: async () => { throw new Error('down'); } })).rejects.toMatchObject({ status: 502 });
  });

  test('a query that is missing is a 400', async () => {
    await expect(call({ action: 'lookup', args: {}, env: {}, fetch: wiki([]) })).rejects.toMatchObject({ status: 400 });
  });

  test('a plain Ukrainian question keeps its Wikipedia page (filler words are not search words)', async () => {
    // "Що таке Київ?": the question words що and таке are filler, so the search is for Київ alone and the page is about it.
    const urls = [];
    const fetch = async (u, init) => { urls.push(String(u)); return wiki([
      page(1, 'Київ', 'Київ — столиця та найбільше місто України, адміністративний центр Київської області.'),
    ])(u, init); };
    const out = await call({ action: 'lookup', args: { query: 'Що таке Київ?' }, env: {}, fetch });
    expect(hostOf(urls[0])).toBe('uk.wikipedia.org');
    expect(new URL(urls[0]).searchParams.get('gsrsearch')).toBe('київ');
    expect(out.map((p) => p.title)).toEqual(['Київ']);
  });
});

describe('mentions (Hacker News, GitHub, npm, Wikipedia)', () => {
  const ok = (body) => json(body);
  const answers = {
    'hn.algolia.com': () => ok({ hits: [
      { title: 'Show HN: flisk.sh', url: 'https://flisk.sh', points: 5, num_comments: 2, objectID: '42' },
      { title: 'Other', url: 'https://other.dev', points: 1, num_comments: 0, objectID: '43' },
    ] }),
    'api.github.com': () => ok({ items: [{ full_name: 'x/flisk', html_url: 'https://github.com/x/flisk', description: 'deploy flisk.sh apps', homepage: null }] }),
    'registry.npmjs.org': () => ok({ objects: [{ package: { name: 'flisk', description: 'CLI for flisk.sh', links: { npm: 'https://www.npmjs.com/package/flisk' } } }] }),
    'en.wikipedia.org': () => ok({ query: { search: [{ title: 'Flisk', snippet: 'Flisk.sh is a tool' }] } }),
  };
  const route = (table) => async (url) => {
    const host = hostOf(url);
    return table[host] ? table[host](new URL(String(url))) : new Response('none', { status: 500 });
  };

  test('each source keeps only the results that contain the name', async () => {
    const out = await call({ action: 'mentions', args: { name: 'flisk.sh' }, env: {}, fetch: route(answers) });
    expect(out.map((m) => m.title)).toEqual(['Hacker News: Show HN: flisk.sh', 'GitHub: x/flisk', 'npm: flisk', 'Wikipedia: Flisk']);
    expect(out[0].url).toBe('https://news.ycombinator.com/item?id=42');
  });

  test('a name shorter than 3 characters is a 400', async () => {
    await expect(call({ action: 'mentions', args: { name: 'ab' }, env: {}, fetch: route(answers) })).rejects.toMatchObject({ status: 400 });
  });

  test('one source that fails does not stop the others', async () => {
    const fetch = route({ ...answers, 'hn.algolia.com': () => { throw new Error('down'); } });
    const out = await call({ action: 'mentions', args: { name: 'flisk.sh' }, env: {}, fetch });
    expect(out.some((m) => m.title.startsWith('GitHub'))).toBe(true);
    expect(out.some((m) => m.title.startsWith('Hacker News'))).toBe(false);
  });

  test('entities in a Wikipedia snippet are decoded, as search and read do', async () => {
    const fetch = route({ ...answers, 'en.wikipedia.org': () => ok({ query: { search: [{ title: 'Flisk', snippet: 'Flisk.sh is &quot;a tool&quot; &amp; more' }] } }) });
    const out = await call({ action: 'mentions', args: { name: 'flisk.sh' }, env: {}, fetch });
    const wiki = out.find((m) => m.title === 'Wikipedia: Flisk');
    expect(wiki.text).toBe('Flisk.sh is "a tool" & more');
  });

  test('mentions answers a lone surrogate with 400, not a 502 URI error', async () => {
    // A name with an unpaired UTF-16 surrogate cannot be URL-encoded: it is the caller's bad input, and the JS error text stays out.
    const fetch = route(answers);
    const err = await call({ action: 'mentions', args: { name: 'abcdef\ud83e' }, env: {}, fetch }).catch((e) => e);
    expect(err).toMatchObject({ status: 400, message: 'name is not valid text' });
    // A valid emoji name is still fine.
    await expect(call({ action: 'mentions', args: { name: 'abc\u{1F980}' }, env: {}, fetch })).resolves.toBeInstanceOf(Array);
  });

  test('when all four sources fail the answer is a 502', async () => {
    await expect(call({ action: 'mentions', args: { name: 'flisk.sh' }, env: {}, fetch: route({}) })).rejects.toMatchObject({ status: 502 });
  });
});

describe('read (a public page or feed, with the private-address guard)', () => {
  test('an HTML page comes back as its text, without its scripts', async () => {
    const fetch = async () => html('<html><script>x()</script><body><h1>Hello &amp; welcome</h1> <p>Text here</p></body></html>');
    expect(await call({ action: 'read', args: { url: 'https://example.com/page' }, env: {}, resolve: publicDns, fetch })).toEqual({
      url: 'https://example.com/page', host: 'example.com', items: [], text: 'Hello & welcome Text here',
    });
  });

  test('numeric and named character references in a page are decoded, nbsp included', async () => {
    const fetch = async () => html('<html><body><p>Hello &amp; &lt;world&gt; &#1055;&#1088;&#1080;&#1074;&#1110;&#1090;. It&#8217;s &#39;ok&#39;&nbsp;now &#x41;</p></body></html>');
    const out = await call({ action: 'read', args: { url: 'https://example.com/entities' }, env: {}, resolve: publicDns, fetch });
    expect(out.text).toBe('Hello & world Привіт. It\u2019s \'ok\' now A');
  });

  test('numeric references in feed titles are decoded too, and &amp;lt; is decoded once only', async () => {
    const body = '<rss><channel><item><title>Ціна &#8217;сьогодні&#8217; &amp;lt;x&amp;gt;</title><link>https://news.example/9</link></item></channel></rss>';
    const out = await call({ action: 'read', args: { url: 'https://news.example/feed2' }, env: {}, resolve: publicDns, fetch: async () => new Response(body, { status: 200 }) });
    expect(out.items).toEqual([{ title: 'Ціна \u2019сьогодні\u2019 &lt;x&gt;', link: 'https://news.example/9' }]);
  });

  test('a feed comes back as its titles with links', async () => {
    const body = '<rss><channel><item><title>First &amp; story</title><link>https://news.example/1</link></item>'
      + '<item><title>Second</title><link>https://news.example/2</link></item></channel></rss>';
    const out = await call({ action: 'read', args: { url: 'https://news.example/feed' }, env: {}, resolve: publicDns, fetch: async () => new Response(body, { status: 200 }) });
    expect(out.items).toEqual([{ title: 'First & story', link: 'https://news.example/1' }, { title: 'Second', link: 'https://news.example/2' }]);
    expect(out.text).toBe('');
  });

  test('a private, local or non-web address is refused as a 400 and never fetched', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return html('x'); };
    for (const url of ['http://127.0.0.1/admin', 'http://localhost:8080/', 'http://localhost./', 'http://10.1.2.3/', 'http://[::1]/', 'ftp://example.com/', 'not a url']) {
      await expect(call({ action: 'read', args: { url }, env: {}, resolve: publicDns, fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(calls).toBe(0);
  });

  test('a redirect into a private address is refused as a 400', async () => {
    const calls = [];
    const fetch = async (u) => {
      calls.push(String(u));
      return new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/secret' } });
    };
    await expect(call({ action: 'read', args: { url: 'https://example.com/go' }, env: {}, resolve: publicDns, fetch })).rejects.toMatchObject({ status: 400 });
    expect(calls.length).toBe(1);
  });

  test('a redirect to another public page is followed, one checked hop at a time', async () => {
    const calls = [];
    const fetch = async (u) => {
      calls.push(String(u));
      if (calls.length === 1) return new Response(null, { status: 301, headers: { location: '/final' } });
      return html('<p>Done</p>');
    };
    const out = await call({ action: 'read', args: { url: 'https://example.com/start' }, env: {}, resolve: publicDns, fetch });
    expect(out.url).toBe('https://example.com/final');
    expect(out.text).toBe('Done');
    expect(calls.length).toBe(2);
  });

  test('a redirect loop stops after five hops with a 502', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return new Response(null, { status: 302, headers: { location: 'https://example.com/loop' } }); };
    await expect(call({ action: 'read', args: { url: 'https://example.com/loop' }, env: {}, resolve: publicDns, fetch })).rejects.toMatchObject({ status: 502 });
    expect(calls).toBe(5);
  });

  test('an upstream error page is a 502, and an empty page is a 502', async () => {
    await expect(call({ action: 'read', args: { url: 'https://example.com/x' }, env: {}, resolve: publicDns, fetch: async () => html('gone', 404) })).rejects.toMatchObject({ status: 502 });
    await expect(call({ action: 'read', args: { url: 'https://example.com/x' }, env: {}, resolve: publicDns, fetch: async () => html('   ') })).rejects.toMatchObject({ status: 502 });
  });

  test('a public-looking name that resolves to a loopback address is refused as a 400 and never fetched', async () => {
    // localtest.me resolves to 127.0.0.1: the literal host name looks public, so only the DNS answer shows it is local.
    let calls = 0;
    const fetch = async () => { calls++; return html('SECRET-LOCAL-PAGE'); };
    const resolve = async () => ['127.0.0.1'];
    await expect(call({ action: 'read', args: { url: 'http://localtest.me:8870/secret' }, env: {}, fetch, resolve })).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(0);
  });

  test('a name with one private address among its answers is refused, even when another answer is public', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return html('x'); };
    const resolve = async () => ['93.184.216.34', '10.0.0.7'];
    await expect(call({ action: 'read', args: { url: 'https://mixed.example/' }, env: {}, fetch, resolve })).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(0);
  });

  test('a private IPv6 answer (unique local, link-local, loopback, mapped IPv4) is refused', async () => {
    for (const ip of ['::1', '::', 'fd00::5', 'fe80::1', '::ffff:127.0.0.1']) {
      let calls = 0;
      const fetch = async () => { calls++; return html('x'); };
      await expect(call({ action: 'read', args: { url: 'https://v6.example/' }, env: {}, fetch, resolve: async () => [ip] })).rejects.toMatchObject({ status: 400 });
      expect(calls).toBe(0);
    }
  });

  test('a redirect to a public-looking name that resolves to a private address is refused on that hop', async () => {
    const calls = [];
    const fetch = async (u) => {
      calls.push(String(u));
      return new Response(null, { status: 302, headers: { location: 'http://localtest.me:8870/secret' } });
    };
    const resolve = async (name) => (name === 'localtest.me' ? ['127.0.0.1'] : ['93.184.216.34']);
    await expect(call({ action: 'read', args: { url: 'https://example.com/go' }, env: {}, fetch, resolve })).rejects.toMatchObject({ status: 400 });
    expect(calls).toEqual(['https://example.com/go']);
  });

  test('read refuses a name whose only address is an IPv4-mapped loopback', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return html('x'); };
    for (const ip of ['::ffff:7f00:1', '::ffff:a9fe:a9fe', '::7f00:1', '64:ff9b::7f00:1']) {
      await expect(call({ action: 'read', args: { url: 'https://rebind.example.org/' }, env: {}, fetch, resolve: async () => [ip] })).rejects.toMatchObject({ status: 400 });
    }
    expect(calls).toBe(0);
  });

  test('read refuses a redirect hop to such a name', async () => {
    const calls = [];
    const fetch = async (u) => {
      calls.push(String(u));
      return new Response(null, { status: 302, headers: { location: 'https://hop-bad.example.org/' } });
    };
    const resolve = async (name) => (name === 'hop-bad.example.org' ? ['::ffff:a9fe:a9fe'] : ['93.184.216.34']);
    await expect(call({ action: 'read', args: { url: 'https://example.com/go' }, env: {}, fetch, resolve })).rejects.toMatchObject({ status: 400 });
    expect(calls).toEqual(['https://example.com/go']);
  });

  test('isPrivateAddress reads IPv4-mapped, IPv4-compatible, NAT64 and 6to4 forms', () => {
    for (const ip of ['::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:a00:1', '::7f00:1', '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '2002:7f00:1::', '::ffff:127.0.0.1', '0:0:0:0:0:ffff:7f00:0001']) {
      expect([ip, isPrivateAddress(ip)]).toEqual([ip, true]);
    }
    for (const ip of ['::ffff:808:808', '64:ff9b::808:808', '2002:5db8:d822::', '::ffff:5db8:d822', '2606:4700::1111']) {
      expect([ip, isPrivateAddress(ip)]).toEqual([ip, false]);
    }
  });

  test('a name that cannot be resolved is a 502 and is never fetched', async () => {
    let calls = 0;
    const fetch = async () => { calls++; return html('x'); };
    await expect(call({ action: 'read', args: { url: 'https://nowhere.example/' }, env: {}, fetch, resolve: async () => { throw new Error('dns down'); } })).rejects.toMatchObject({ status: 502 });
    await expect(call({ action: 'read', args: { url: 'https://nowhere.example/' }, env: {}, fetch, resolve: async () => [] })).rejects.toMatchObject({ status: 502 });
    expect(calls).toBe(0);
  });

  test('a hostile page with 50k unclosed tags costs linear time, not seconds of CPU', async () => {
    // Each unclosed opener used to rescan the rest of the body (quadratic). A 400 KB page is the PAGE_LIMIT.
    const hostile = [
      '<script>'.repeat(50000),
      '<item>'.repeat(50000),
      '<entry>'.repeat(40000),
      '<![CDATA['.repeat(40000),
      '<a'.repeat(200000),
    ];
    for (const body of hostile) {
      const t0 = performance.now();
      const out = await call({ action: 'read', args: { url: 'https://example.com/hostile' }, env: {}, resolve: publicDns, fetch: async () => html(body) }).catch((e) => e);
      const ms = performance.now() - t0;
      expect(ms).toBeLessThan(1000);
      expect(out).toBeDefined();
    }
  });

  test('isPrivateAddress refuses private and local addresses and allows public ones', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '::1', 'fc00::1', '::ffff:10.0.0.1']) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['93.184.216.34', '2606:4700::1111']) expect(isPrivateAddress(ip)).toBe(false);
  });

  test('isPrivateHost knows loopback, private, link-local and local names', () => {
    for (const h of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.16.0.1', '169.254.1.1', '192.0.0.8', '192.0.2.1', '[::1]', 'localhost', 'localhost.', 'intranet.internal', 'intranet.internal.']) expect(isPrivateHost(h)).toBe(true);
    for (const h of ['8.8.8.8', '172.32.0.1', '192.0.78.12', 'example.com']) expect(isPrivateHost(h)).toBe(false);
  });
});

describe('upstream bodies are capped while they are read', () => {
  const MB = 1024 * 1024;
  // A body of `count` megabytes, made on demand. `state.pulled` counts the megabytes the adapter actually took from it.
  const bigBody = (count, state) => {
    const chunk = new Uint8Array(MB).fill(0x61);
    let sent = 0;
    return new ReadableStream({
      pull(controller) {
        if (sent >= count) return controller.close();
        sent++;
        state.pulled = sent;
        controller.enqueue(chunk);
      },
    });
  };
  const bigAnswer = (count, state, type = 'application/json') => new Response(bigBody(count, state), { status: 200, headers: { 'content-type': type } });

  test('a 60 MB search answer is a 502 "upstream too large", and the rest of it is never read', async () => {
    const state = { pulled: 0 };
    const fetch = async () => bigAnswer(60, state);
    await expect(call({ action: 'search', args: { query: 'bun' }, env: {}, fetch })).rejects.toMatchObject({ status: 502, message: 'upstream too large' });
    expect(state.pulled).toBeLessThanOrEqual(3);
  });

  test('a 20 MB page through read is a 502 "upstream too large", not a 200 cut to 6000 characters', async () => {
    const state = { pulled: 0 };
    const fetch = async () => bigAnswer(20, state, 'text/html');
    await expect(call({ action: 'read', args: { url: 'https://example.com/big' }, env: {}, resolve: publicDns, fetch })).rejects.toMatchObject({ status: 502, message: 'upstream too large' });
    expect(state.pulled).toBeLessThanOrEqual(3);
  });

  test('a 60 MB answer from a mentions source is a 502 "upstream too large", and the rest is never read', async () => {
    const state = { pulled: 0 };
    const fetch = async () => bigAnswer(60, state);
    await expect(call({ action: 'mentions', args: { name: 'flisk.sh' }, env: {}, fetch })).rejects.toMatchObject({ status: 502, message: 'upstream too large' });
    expect(state.pulled).toBeLessThanOrEqual(12);
  });

  test('an answer just under the cap is still read whole', async () => {
    const answer = json({ items: [{ full_name: 'x/y', html_url: 'https://github.com/x/y', description: 'the x/y tool' }] });
    const out = await call({ action: 'mentions', args: { name: 'x/y' }, env: {}, fetch: async (u) => (hostOf(u) === 'api.github.com' ? answer : new Response('none', { status: 500 })) });
    expect(out.map((m) => m.title)).toEqual(['GitHub: x/y']);
  });
});

describe('dispatch', () => {
  test('an unknown action is a 400', async () => {
    await expect(call({ action: 'delete', args: {}, env: {}, fetch: async () => json({}) })).rejects.toMatchObject({ status: 400 });
  });
});
