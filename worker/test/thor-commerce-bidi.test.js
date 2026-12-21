// Upstream product text from Thor is cleaned the way the approval-line sanitizer cleans it: bidi overrides, isolates, zero-width
// characters and C1 controls become spaces, so a chat UI or model cannot be shown reversed or spoofed text through a read answer.
import { describe, expect, test } from 'bun:test';
import { call } from '../src/adapters/thor-storefront.js';

const store = { slug: 'acme-shop', storeId: 'st_1', priceChannelId: 'pc_1', country: 'DE', currency: 'EUR' };
const money = (c) => ({ centAmount: c, currencyCode: 'EUR', fractionDigits: 2 });
const variant = { id: 'v1', name: 'Small\u202eevil', price: { value: money(1250) }, availability: { availableForSale: true } };
const product = (name, description) => ({
  id: 'p1',
  name,
  description,
  heroVariant: variant,
  variants: { nodes: [variant] },
  categories: { nodes: [{ id: 'cat-1', name: 'Candles\u2066x\u2069' }] },
});
const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const fetchWith = (p) => async (url, init) => {
  const op = JSON.parse(init.body).operationName;
  if (op === 'ProductGrid') return reply({ data: { products: { nodes: [p], pageInfo: { hasNextPage: false, endCursor: null } }, categories: { nodes: [] } } });
  return reply({ data: { product: p } });
};

describe('upstream product text is cleaned of bidi and zero-width characters', () => {
  test('a right-to-left override in a product name becomes a space, then the text is trimmed', async () => {
    const out = await call({ action: 'products_list', args: store, fetch: fetchWith(product('Candle\u202eevil', 'ok')) });
    expect(out.products[0].name).toBe('Candle evil');
  });

  test('isolates, zero-width characters, BOM and line separators are cleaned in product_get too', async () => {
    const p = product('A​b\u2066c\u2069d﻿e f g⁠h\u0085i', 'De\u202ascription');
    const out = await call({ action: 'product_get', args: { ...store, id: 'p1' }, fetch: fetchWith(p) });
    expect(out.product.name).toBe('A b c d e f g h i');
    expect(out.product.description).toBe('De scription');
  });

  test('variant names are cleaned as well', async () => {
    const out = await call({ action: 'products_list', args: store, fetch: fetchWith(product('Candle', 'ok')) });
    expect(out.products[0].variants[0].name).toBe('Small evil');
  });
});
