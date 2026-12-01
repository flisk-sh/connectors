// The Thor storefront documents are copied from flisk-sh/flisk-thor-storefront (ADR 0106). Each one's hash is pinned here, so an edit to a
// document fails this test until the pin is changed on purpose, with the reference commit it was copied from.
import { describe, expect, test } from 'bun:test';
import { THOR_DOCUMENTS, THOR_REFERENCE } from '../src/thor-documents.js';

const PINS = {
  ProductGrid: '196be363e65bc22177b42090c3f97ac267ec73e25b958c43064abf012865f090',
  ProductDetail: 'e783cd214f71225a8886141e8531e7ec4955e82dd1c16c73a44a2fc808ee7db3',
  ProductPrice: '081ba2dc4210f683b99e5796edd22cb5e41803a7e935bea322927e69100de153',
  CartCreate: '2165f3783bc6f7b145fcd4300e68922a566cc5b0fcc0879e427f248302c71bbc',
  CartAddLine: '2aca8378ef04974e8a9e4fc1bdec257c94b4ce3a6c63d4d2e9fbeb11a7182dfa',
};

describe('the Thor documents', () => {
  test('the reference is the commit the chat copy was taken from', () => {
    expect(THOR_REFERENCE).toEqual({ repo: 'flisk-sh/flisk-thor-storefront', commit: 'a3cb11bd241e2cf8bb9cfa92707ae249a6510ae0' });
  });

  test('exactly the five operations, each pinned to its copied text', () => {
    expect(Object.keys(THOR_DOCUMENTS).sort()).toEqual(Object.keys(PINS).sort());
    for (const [name, pin] of Object.entries(PINS)) {
      expect(new Bun.CryptoHasher('sha256').update(THOR_DOCUMENTS[name]).digest('hex'), name).toBe(pin);
    }
  });

  test('each document names its operation and the reads never mutate', () => {
    for (const [name, text] of Object.entries(THOR_DOCUMENTS)) {
      expect(text).toContain(`${name}(`);
      expect(text.endsWith('\n')).toBe(true);
      if (['ProductGrid', 'ProductDetail', 'ProductPrice'].includes(name)) expect(text.startsWith('query ')).toBe(true);
      else expect(text.startsWith('mutation ')).toBe(true);
    }
  });
});
