// Phrase parsers for web search. Cases ported from chat's test/plugin-search.test.js and the decision cases of test/lookup.test.js.
import { describe, expect, test } from 'bun:test';
import { mentionName, parseSearchCommand, searchWords, wantsLookup } from './web-search.js';

describe('parseSearchCommand', () => {
  test('parses "search the web for ..." and keeps the query as typed', () => {
    expect(parseSearchCommand('search the web for Cheap Flights to Bled')).toEqual({ cmd: 'web-search', query: 'Cheap Flights to Bled' });
    expect(parseSearchCommand('Please search web node.js v22!')).toEqual({ cmd: 'web-search', query: 'node.js v22!' });
    expect(parseSearchCommand('web search ljubljana')).toEqual({ cmd: 'web-search', query: 'ljubljana' });
  });

  test('a polite phrase in front is dropped, repeatedly', () => {
    expect(parseSearchCommand('could you please search the web for bun release')).toEqual({ cmd: 'web-search', query: 'bun release' });
  });

  test('returns null without a query, for questions and for look-alikes', () => {
    expect(parseSearchCommand('search the web')).toBeNull();
    expect(parseSearchCommand('search the web for')).toBeNull();
    expect(parseSearchCommand('how do I search the web for x')).toBeNull();
    expect(parseSearchCommand('search slack for x')).toBeNull();
    expect(parseSearchCommand('build a web search engine')).toBeNull();
    expect(parseSearchCommand(`search the web for ${'a'.repeat(200)}`)).toBeNull();
    expect(parseSearchCommand('')).toBeNull();
    expect(parseSearchCommand(null)).toBeNull();
  });
});

describe('searchWords', () => {
  test('the search words are the subject of the question, without the filler', () => {
    expect(searchWords('The Animals - House Of The Rising Sun - this is the best song yes not??')).toBe('animals house rising sun song');
    expect(searchWords('why is the sky blue?')).toBe('sky blue');
    expect(searchWords('yes ok thanks')).toBe('');
  });
});

describe('mentionName', () => {
  test('a who-cites question names the thing cited', () => {
    expect(mentionName('who cited flisk.sh')).toBe('flisk.sh');
  });

  test('any other question names nothing', () => {
    expect(mentionName('is Inception good')).toBe('');
  });
});

describe('wantsLookup', () => {
  test('only a plain question about the world is looked up', () => {
    expect(wantsLookup('is Inception a good movie?')).toBe(true);
    expect(wantsLookup('який рецепт борщу найкращий')).toBe(true);
    expect(wantsLookup('hello')).toBe(false);
    expect(wantsLookup('thanks!')).toBe(false);
    expect(wantsLookup('what is the bitcoin price right now')).toBe(false);
    expect(wantsLookup('get me some news today')).toBe(false);
    expect(wantsLookup('read https://example.com and sum it up')).toBe(false);
    expect(wantsLookup('make a website for a bakery', { building: true })).toBe(false);
    expect(wantsLookup('what is in this file', { files: 1 })).toBe(false);
  });

  test('a question with no name and too few subject words is not looked up', () => {
    expect(wantsLookup('ok cool')).toBe(false);
    expect(wantsLookup('why is the sky blue?')).toBe(false);
    expect(wantsLookup('the animals house of the rising sun best song?')).toBe(true);
  });

  test('a request to make a picture is not looked up', () => {
    for (const q of ['generate a photo of cat taking a mirror selfie', 'can you draw a dragon in the Alps', 'please make a logo for Hearth Bakery', 'a photo of a red fox in snow', 'згенеруй фото кота на дивані']) {
      expect(wantsLookup(q)).toBe(false);
    }
    // Questions that only share a word with those still get their facts.
    for (const q of ['who created Linux and when?', 'The Picture of Dorian Gray summary', 'makeup history in ancient Egypt', 'what makes Rome a great city to visit']) {
      expect(wantsLookup(q)).toBe(true);
    }
  });
});
