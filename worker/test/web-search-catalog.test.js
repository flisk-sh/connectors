// The catalog's output description for each web-search action must match the shape the adapter really answers.
// Regression: lookup and mentions answer a bare list, but the catalog declared {pages} and {sources}.
import { describe, expect, test } from 'bun:test';
import { CATALOG } from '../src/catalog.generated.js';
import { call } from '../src/adapters/web-search.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const capabilities = Object.fromEntries(CATALOG['web-search'].capabilities.map((c) => [c.id, c]));

// One answer per host, enough for each action to return a non-empty answer.
const fetch = async (url) => {
  const u = new URL(String(url));
  if (u.host === 'en.wikipedia.org' && u.searchParams.has('gsrsearch')) {
    return json({ query: { pages: { 0: { index: 0, title: 'Bled', extract: 'Bled is a town in Slovenia.', fullurl: 'https://en.wikipedia.org/wiki/Bled' } } } });
  }
  if (u.host === 'hn.algolia.com') return json({ hits: [{ title: 'Cloudflare status', url: 'https://www.cloudflarestatus.com', points: 3, num_comments: 1, objectID: '7' }] });
  return new Response('none', { status: 500 });
};

describe('web-search catalog output matches the live answer shape', () => {
  test('lookup and mentions describe a bare list, and answer one', async () => {
    expect(typeof capabilities.lookup.output).toBe('string');
    expect(capabilities.lookup.output).toMatch(/^list of /);
    expect(typeof capabilities.mentions.output).toBe('string');
    expect(capabilities.mentions.output).toMatch(/^list of /);

    const pages = await call({ action: 'lookup', args: { query: 'What is Bled' }, env: {}, fetch });
    expect(Array.isArray(pages)).toBe(true);
    expect(pages.length).toBeGreaterThan(0);
    expect(Object.keys(pages[0]).sort()).toEqual(['text', 'title', 'url']);

    const sources = await call({ action: 'mentions', args: { name: 'cloudflare' }, env: {}, fetch });
    expect(Array.isArray(sources)).toBe(true);
    expect(sources.length).toBeGreaterThan(0);
    expect(Object.keys(sources[0]).sort()).toEqual(['text', 'title', 'url']);
  });

  test('search and read declare the keys their answer has', async () => {
    const searchOut = capabilities.search.output;
    expect(typeof searchOut).toBe('object');
    expect(Object.keys(searchOut)).toEqual(['results']);
    const readOut = capabilities.read.output;
    expect(Object.keys(readOut).sort()).toEqual(['items', 'text']);
  });
});
