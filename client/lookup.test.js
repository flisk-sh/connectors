import { describe, expect, it } from 'bun:test';
import { about, keepSources, related, wikiFor, wikiSearchUrl } from './lookup.js';

describe('wikiFor', () => {
  it('uses Ukrainian for Cyrillic questions and English otherwise', () => {
    expect(wikiFor('яка найкраща пісня')).toBe('uk');
    expect(wikiFor('who wrote Hamlet')).toBe('en');
    expect(wikiFor(null)).toBe('en');
  });
});

describe('wikiSearchUrl', () => {
  it('builds the MediaWiki search for the subject words, in the question language', () => {
    const u = new URL(wikiSearchUrl('who wrote the novel Dune'));
    expect(u.origin).toBe('https://en.wikipedia.org');
    expect(u.searchParams.get('gsrsearch')).toBe('wrote novel dune');
    expect(u.searchParams.get('exintro')).toBe('1');
    expect(new URL(wikiSearchUrl('хто написав Гамлета')).hostname).toBe('uk.wikipedia.org');
  });
  it('is empty when the question has no subject', () => {
    expect(wikiSearchUrl('ok thanks')).toBe('');
  });
});

describe('related', () => {
  it('a page is a source only when the question names all of its title', () => {
    expect(related('Inception', 'what is Inception about')).toBe(true);
    expect(related('Inception (soundtrack)', 'the Inception soundtrack')).toBe(true);
    expect(related('Adults', 'how much sleep do adults need')).toBe(true);
    expect(related('Android 17', 'bun release')).toBe(false);
    expect(related('', 'anything')).toBe(false);
  });
});

describe('about', () => {
  it('a page must say something of the question when its title leaves two subject words out', () => {
    const sleepless = { title: 'Adults', text: 'A TV series about a family.' };
    expect(about(sleepless, 'how much sleep do adults need')).toBe(false);
    const sleep = { title: 'Adults', text: 'Adults need seven hours of sleep a night.' };
    expect(about(sleep, 'how much sleep do adults need')).toBe(true);
  });
  it('a title that covers the subject needs no text match', () => {
    expect(about({ title: 'Dune', text: 'unrelated' }, 'dune novel')).toBe(true);
  });
});

describe('keepSources', () => {
  it('keeps related and about pages, best first, at most two, with cleaned text', () => {
    const pages = [
      { index: 2, title: 'Dune (novel)', fullurl: 'https://en.wikipedia.org/wiki/Dune_(novel)', extract: '  Dune   is a novel   by Frank Herbert. ' },
      { index: 1, title: 'Dune', fullurl: 'https://en.wikipedia.org/wiki/Dune', extract: 'Dune is a 1965 novel.' },
      { index: 3, title: 'Android 17', fullurl: 'https://en.wikipedia.org/wiki/Android_17', extract: 'Dune appears here.' },
    ];
    const out = keepSources(pages, 'dune novel', 2);
    expect(out.map((p) => p.title)).toEqual(['Dune', 'Dune (novel)']);
    expect(out[1].text).toBe('Dune is a novel by Frank Herbert.');
  });
  it('a bad list is no sources, never a throw', () => {
    expect(keepSources(null, 'dune')).toEqual([]);
    expect(keepSources([{ title: 'x' }], 'x')).toEqual([]);
  });
});
