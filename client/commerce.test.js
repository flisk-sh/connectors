// The commerce phrase parser, with the phrases the connector lists as its voice (connectors/commerce.json). Ported from chat's
// test/plugin-commerce.test.js; the chat-side connector run (the shop's answer cards) stays in chat.
import { describe, expect, it } from 'bun:test';
import { parseCommerceCommand } from './commerce.js';
import commerce from '../connectors/commerce.json';

describe('parseCommerceCommand', () => {
  it('parses every voice phrase the connector lists', () => {
    expect(commerce.voice.length).toBeGreaterThan(0);
    for (const v of commerce.voice) expect(parseCommerceCommand(v)).not.toBeNull();
  });
  it('parses the three read-only commands', () => {
    expect(parseCommerceCommand('show shop products')).toEqual({ cmd: 'products' });
    expect(parseCommerceCommand('List shop collections')).toEqual({ cmd: 'collections' });
    expect(parseCommerceCommand('open product gid:p-1')).toEqual({ cmd: 'get-product', handle: 'gid:p-1' });
    expect(parseCommerceCommand('Please show shop products!')).toEqual({ cmd: 'products' });
    expect(parseCommerceCommand('could you open product candle-1.')).toEqual({ cmd: 'get-product', handle: 'candle-1' });
    expect(parseCommerceCommand('tell me list shop collections')).toEqual({ cmd: 'collections' });
  });
  it('ignores questions, code requests and anything that could write', () => {
    for (const t of ['how do I show shop products', 'build me a shop', 'show shop', 'show shop products and prices', 'open product', 'open product a b', 'open product ../../x', 'open product a/b', 'buy shop products', 'checkout', 'pay for product 1', 'create order', '', 'show shop products '.repeat(10)]) {
      expect(parseCommerceCommand(t)).toBeNull();
    }
  });
  it('has no command that pays, orders or adds to a cart', () => {
    for (const t of ['add product 1 to cart', 'order product 1', 'pay now']) expect(parseCommerceCommand(t)).toBeNull();
  });
  it('refuses input longer than 120 characters', () => {
    expect(parseCommerceCommand(`open product ${'a'.repeat(200)}`)).toBeNull();
  });
});
