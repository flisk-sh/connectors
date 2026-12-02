import { expect, test } from 'bun:test';
import { POLITE, words } from './words.js';

test('POLITE lists the leading phrases', () => {
  expect(POLITE).toEqual([['please'], ['can', 'you'], ['could', 'you'], ['tell', 'me']]);
});

test('a polite lead is dropped, repeatedly, and casing is kept', () => {
  expect(words('please could you tell me Weather In Bled')).toEqual(['Weather', 'In', 'Bled']);
  expect(words('  Bled  ')).toEqual(['Bled']);
});

test('a phrase that is all polite words stays, so nothing is lost', () => {
  expect(words('please')).toEqual(['please']);
  expect(words('tell me')).toEqual(['tell', 'me']);
});

test('empty and missing input give one empty word, not a crash', () => {
  expect(words('')).toEqual(['']);
  expect(words(undefined)).toEqual(['']);
});

// Trailing punctuation on a polite word ("please, open drive") must not stop it being dropped.
test('a polite lead with trailing punctuation is dropped', () => {
  expect(words('please, open drive')).toEqual(['open', 'drive']);
  expect(words('could you, open drive')).toEqual(['open', 'drive']);
  expect(words('can you! open drive?')).toEqual(['open', 'drive?']);
  expect(words('Please. Tell me, open drive')).toEqual(['open', 'drive']);
});
