import { afterEach, expect, test } from 'bun:test';
import { realFetch } from '../gates/lib.mjs';

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

const record = () => {
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return new Response('ok');
  };
  return seen;
};

test('a gate reaches a listed upstream over https', async () => {
  const seen = record();
  await realFetch('https://api.github.com/repos/flisk-sh/connectors');
  await realFetch(new URL('https://search.flisk.si/mcp'));
  expect(seen).toEqual(['https://api.github.com/repos/flisk-sh/connectors', 'https://search.flisk.si/mcp']);
});

test('a gate reaches no other host and nothing without https', () => {
  const seen = record();
  for (const url of [
    'https://evil.example/',
    'https://api.github.com.evil.example/',
    'https://api.github.com@evil.example/',
    'https://127.0.0.1/',
    'http://api.github.com/',
  ]) {
    expect(() => realFetch(url)).toThrow('a gate may not reach');
  }
  expect(seen).toEqual([]);
});
