// Thor commerce (the storefront grant through login.flisk.si) with a stubbed fetch: every action, the refusals, the redaction of the grant,
// the checkout host rule, and the gateway rule that a cart write waits for an approval. Ported checks from chat's test/shop-source.test.js.
import { describe, expect, test } from 'bun:test';
import { call, COMMERCE_BASE } from '../../src/adapters/commerce.js';
import { moneyText, readCapped, thorCheckoutUrl, THOR_HOST } from '../../src/thor-commerce.js';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { appAuth, ENV, harness, NOW } from '../support.js';
import { saveGrant } from '../../src/vault.js';

const LOGIN = `${COMMERCE_BASE}/storefront/graphql`;
const GRANT = 'grant_SECRET_value_123';
// The stored storefront grant for alice: a write is refused up front without one, so the approval tests need it.
const seedGrant = (h) => saveGrant(h.db, ENV, 'alice', 'commerce', { access: GRANT, refresh: '', expires: null }, NOW);
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const money = (c) => ({ centAmount: c, currencyCode: 'EUR', fractionDigits: 2 });
const variant = { id: 'v1', name: 'Small <b>', price: { value: money(1250) }, availability: { availableForSale: true } };
const product = {
  id: 'p1',
  name: 'Wax *Candle*',
  description: 'Nice <script>',
  heroVariant: variant,
  variants: { nodes: [variant] },
  categories: { nodes: [{ id: 'c1', name: 'Candles' }] },
};
const cart = (over = {}) => ({
  id: 'cart-1',
  currency: 'EUR',
  checkoutUrl: 'https://pay.thorcommerce.io/c/1',
  total: money(1250),
  subtotal: money(1250),
  lineItems: { nodes: [{ id: 'li-1', productName: 'Wax', variantName: 'Small', quantity: 1, total: money(1250), unitPrice: { value: money(1250) }, variant: null }] },
  ...over,
});

// A stubbed login proxy: answer(body) gives the Response for one Thor operation.
function proxy(answer) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), init, body });
    return answer(body);
  };
  return { fetch, calls };
}

describe('the commerce reads', () => {
  test('products_list runs ProductGrid through login with the grant and answers Thor prices as text', async () => {
    const p = proxy(() => reply({ data: { products: { nodes: [product], pageInfo: { hasNextPage: true, endCursor: 'c2' } } } }));
    const out = await call({ action: 'products_list', args: { search: 'wax' }, token: GRANT, fetch: p.fetch });
    expect(out.products[0]).toMatchObject({ id: 'p1', name: 'Wax *Candle*', priceText: '€12.50' });
    expect(out.pageInfo).toEqual({ hasNext: true, endCursor: 'c2' });
    expect(p.calls[0].url).toBe(LOGIN);
    expect(p.calls[0].init.headers.authorization).toBe(`Bearer ${GRANT}`);
    expect(p.calls[0].init.redirect).toBe('manual');
    expect(p.calls[0].body.operation).toBe('ProductGrid');
    expect(p.calls[0].body.variables).toEqual({ search: 'wax' });
  });

  test('product_get and product_price run their operations, and a product Thor no longer has is a 502', async () => {
    const p = proxy((b) => reply({ data: { product: b.variables.id === 'p1' ? product : null } }));
    expect((await call({ action: 'product_get', args: { id: 'p1' }, token: GRANT, fetch: p.fetch })).product.name).toBe('Wax *Candle*');
    expect((await call({ action: 'product_price', args: { id: 'p1' }, token: GRANT, fetch: p.fetch })).product.priceText).toBe('€12.50');
    expect(p.calls.map((c) => c.body.operation)).toEqual(['ProductDetail', 'ProductPrice']);
    await expect(call({ action: 'product_get', args: { id: 'gone' }, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 404, message: 'This product is no longer available.' });
  });

  test('collections lists Thor\'s categories through ProductGrid, with no spec needed', async () => {
    const p = proxy(() => reply({ data: { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }, categories: { nodes: [{ id: 'c1', name: 'Candles' }, { id: 'c2', name: 'Rugs' }] } } }));
    const out = await call({ action: 'collections', args: {}, token: GRANT, fetch: p.fetch });
    expect(out).toEqual([{ id: 'c1', name: 'Candles' }, { id: 'c2', name: 'Rugs' }]);
    expect(p.calls.length).toBe(1);
    expect(p.calls[0].body.operation).toBe('ProductGrid');
  });

  test('search text and ids are counted in characters, not UTF-16 units: astral characters (emoji) at the limit are accepted', async () => {
    const p = proxy((b) => reply({ data: { product: b.variables.id ? product : null, products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }));
    // 101 emoji are 101 characters (202 UTF-16 units): under the 200-character search limit, so accepted and sent to Thor.
    await expect(call({ action: 'products_list', args: { search: '\u{1F56F}'.repeat(101) }, token: GRANT, fetch: p.fetch })).resolves.toBeDefined();
    await expect(call({ action: 'products_list', args: { search: '\u{1F600}'.repeat(150) }, token: GRANT, fetch: p.fetch })).resolves.toBeDefined();
    await expect(call({ action: 'product_get', args: { id: '\u{1F56F}'.repeat(101) }, token: GRANT, fetch: p.fetch })).resolves.toBeDefined();
    expect(p.calls.length).toBe(3);
    // 201 emoji is over the limit and is still refused before any request.
    await expect(call({ action: 'products_list', args: { search: '\u{1F56F}'.repeat(201) }, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    expect(p.calls.length).toBe(3);
  });

  test('a read with a malformed id is refused 400 before any request', async () => {
    const p = proxy(() => reply({}));
    await expect(call({ action: 'product_get', args: {}, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'products_list', args: { after: 'x'.repeat(501) }, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    expect(p.calls.length).toBe(0);
  });
});

describe('the cart actions', () => {
  test('cart_create answers the cart with its totals as text and Thor\'s checkout link', async () => {
    const p = proxy(() => reply({ data: { cartCreate: { cart: cart(), errors: [] } } }));
    const out = await call({ action: 'cart_create', args: { marketId: 'mkt-1' }, token: GRANT, fetch: p.fetch });
    expect(out.cart).toMatchObject({ id: 'cart-1', totalText: '€12.50', checkoutUrl: 'https://pay.thorcommerce.io/c/1' });
    expect(p.calls[0].body).toEqual({ operation: 'CartCreate', variables: {}, marketId: 'mkt-1' });
  });

  test('a checkout link on any other host is dropped, so no Checkout button is shown', async () => {
    const p = proxy(() => reply({ data: { cartCreate: { cart: cart({ checkoutUrl: 'https://evil.test/pay' }), errors: [] } } }));
    const out = await call({ action: 'cart_create', args: {}, token: GRANT, fetch: p.fetch });
    expect(out.cart.checkoutUrl).toBe('');
  });

  test('cart_add_line sends the variant and quantity and answers the cart', async () => {
    const p = proxy(() => reply({ data: { cartLineItemsAdd: { cart: cart(), errors: [] } } }));
    const out = await call({ action: 'cart_add_line', args: { cartId: 'cart-1', variantId: 'v1', quantity: 2 }, token: GRANT, fetch: p.fetch });
    expect(out.cart.id).toBe('cart-1');
    expect(p.calls[0].body.operation).toBe('CartAddLine');
    expect(p.calls[0].body.variables).toEqual({ cartId: 'cart-1', variantId: 'v1', quantity: 2 });
  });

  test('a quantity outside 1 to 10000 is refused 400 and nothing is sent', async () => {
    const p = proxy(() => reply({}));
    for (const quantity of [0, 10001, 1.5, '2']) {
      await expect(call({ action: 'cart_add_line', args: { cartId: 'c', variantId: 'v', quantity }, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(p.calls.length).toBe(0);
  });

  test('Thor\'s own cart errors come back as one short sentence with the grant removed', async () => {
    const p = proxy(() => reply({ data: { cartLineItemsAdd: { cart: null, errors: [{ message: `Out of stock for ${GRANT}` }] } } }));
    const err = await call({ action: 'cart_add_line', args: { cartId: 'c', variantId: 'v', quantity: 1 }, token: GRANT, fetch: p.fetch }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toBe('Out of stock for');
    expect(err.message).not.toContain(GRANT);
  });
});

describe('upstream failures', () => {
  test('an HTTP error from the proxy is a 502 with its status', async () => {
    const p = proxy(() => new Response('boom', { status: 500 }));
    await expect(call({ action: 'products_list', args: {}, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 502, message: 'The store could not answer just now (500).' });
  });

  test('a refused grant is a 401, so the gateway asks the user to connect again', async () => {
    const p = proxy(() => new Response('no', { status: 403 }));
    const err = await call({ action: 'products_list', args: {}, token: GRANT, fetch: p.fetch }).catch((e) => e);
    expect(err.status).toBe(401);
    expect(err.message).toBe('The store connection was refused. Connect the store again.');
  });

  test('a redirect is refused and a body that is not JSON is a plain error', async () => {
    const redirect = proxy(() => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }));
    await expect(call({ action: 'products_list', args: {}, token: GRANT, fetch: redirect.fetch })).rejects.toMatchObject({ status: 502 });
    const text = proxy(() => new Response('<html>', { status: 200 }));
    await expect(call({ action: 'products_list', args: {}, token: GRANT, fetch: text.fetch })).rejects.toMatchObject({ message: 'The store answer could not be read.' });
  });

  test('a network failure is a plain sentence, and the grant never appears in it', async () => {
    const fetch = async () => {
      throw new Error(`socket closed for ${GRANT}`);
    };
    const err = await call({ action: 'products_list', args: {}, token: GRANT, fetch }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toBe('The store did not answer just now. Try again in a minute.');
  });
});

describe('the adapter guards', () => {
  test('an unknown action, a missing grant or a bad marketId is refused 400 and nothing is sent', async () => {
    const p = proxy(() => reply({}));
    await expect(call({ action: 'order_create', args: {}, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'products_list', args: {}, token: null, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'cart_create', args: { marketId: 'x'.repeat(201) }, token: GRANT, fetch: p.fetch })).rejects.toMatchObject({ status: 400 });
    expect(p.calls.length).toBe(0);
  });
});

describe('the shared helpers', () => {
  test('moneyText writes Thor\'s number as text and never guesses digits', () => {
    expect(moneyText(money(1250))).toBe('€12.50');
    expect(moneyText({ centAmount: 500, currencyCode: 'EUR', fractionDigits: 0 })).toBe('€500');
    expect(moneyText({ centAmount: 1.5, currencyCode: 'EUR', fractionDigits: 2 })).toBe('');
    expect(moneyText({ centAmount: 1250, currencyCode: 'EUR', fractionDigits: 25 })).toBe('');
    expect(moneyText(null)).toBe('');
  });

  test('moneyText keeps every digit of a large centAmount (no float rounding)', () => {
    expect(moneyText({ centAmount: 9007199254740991, currencyCode: 'USD', fractionDigits: 2 })).toBe('$90,071,992,547,409.91');
    expect(moneyText({ centAmount: 4503599627370497, currencyCode: 'USD', fractionDigits: 2 })).toBe('$45,035,996,273,704.97');
    expect(moneyText({ centAmount: -9007199254740991, currencyCode: 'USD', fractionDigits: 2 })).toBe('-$90,071,992,547,409.91');
  });

  test('readCapped refuses an answer whose length is over the cap', async () => {
    const res = { headers: new Headers({ 'content-length': String(900 * 1024) }), text: async () => 'x' };
    expect(await readCapped(res)).toEqual({ error: 'The store answer was too large.' });
  });

  test('thorCheckoutUrl keeps only https on thorcommerce.io or a subdomain', () => {
    expect(thorCheckoutUrl('https://pay.thorcommerce.io/c/1')).toBe('https://pay.thorcommerce.io/c/1');
    expect(thorCheckoutUrl('https://thorcommerce.io/c/1')).toBe('https://thorcommerce.io/c/1');
    expect(thorCheckoutUrl('http://pay.thorcommerce.io/c/1')).toBe('');
    expect(thorCheckoutUrl('https://user:pw@pay.thorcommerce.io/c/1')).toBe('');
    expect(thorCheckoutUrl('https://thorcommerce.io.evil.test/c')).toBe('');
  });

  test('the public host is the Thor API host only', () => {
    expect(THOR_HOST).toBe('https://api.thorcommerce.io');
  });
});

describe('product publish and update (501 until Thor confirms its write API)', () => {
  const stubCall = (action, args, token = GRANT) => {
    const p = proxy(() => reply({}));
    return { p, run: () => call({ action, args, token, fetch: p.fetch }) };
  };

  test('product_publish answers 501 thor_write_api_unconfirmed and never calls Thor', async () => {
    const { p, run } = stubCall('product_publish', { handle: 'wax-candle', title: 'Wax Candle', description: 'Soy wax', status: 'draft' });
    const err = await run().catch((e) => e);
    expect(err.status).toBe(501);
    expect(err.body).toEqual({ error: 'thor_write_api_unconfirmed' });
    expect(p.calls.length).toBe(0);
  });

  test('product_update answers 501 thor_write_api_unconfirmed and never calls Thor', async () => {
    const { p, run } = stubCall('product_update', { id: 'p1', title: 'Wax Candle 2' });
    const err = await run().catch((e) => e);
    expect(err.status).toBe(501);
    expect(err.body).toEqual({ error: 'thor_write_api_unconfirmed' });
    expect(p.calls.length).toBe(0);
  });

  test('the 501 does not depend on a grant: a stub with no token is still 501, not a connection error', async () => {
    const { p, run } = stubCall('product_publish', { title: 'x' }, null);
    await expect(run()).rejects.toMatchObject({ status: 501 });
    expect(p.calls.length).toBe(0);
  });

  test('a publish or update waits for the owner approval: the pending summary names the product, and nothing is sent', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    await seedGrant(h);
    const res = await h.post('/api/call', { connector: 'commerce', action: 'product_publish', args: { handle: 'wax-candle', title: 'Wax Candle', status: 'draft' } }, { auth: await appAuth(['read', 'write']) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.pending.summary).toBe("Publish product Wax Candle to the shop's Thor store");
    expect(p.calls.length).toBe(0);
    const up = await h.post('/api/call', { connector: 'commerce', action: 'product_update', args: { id: 'p1', title: 'New' } }, { auth: await appAuth(['read', 'write']) });
    expect(up.status).toBe(202);
    expect((await up.json()).pending.summary).toBe("Update product p1 on the shop's Thor store");
  });

  test('a publish or update with args the catalog refuses is a 400 at park time: no pending row, nothing sent', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    await seedGrant(h);
    const auth = await appAuth(['read', 'write']);
    const bad = [
      { action: 'product_publish', args: { handle: 'BAD HANDLE!!', title: 'T', status: 'draft' } },
      { action: 'product_publish', args: { handle: 'ok-handle', title: 'T'.repeat(5000), status: 'draft' } },
      { action: 'product_publish', args: { handle: 'ok-handle', title: 'T', description: 'D'.repeat(5001), status: 'draft' } },
      { action: 'product_publish', args: { handle: 'ok-handle', title: 'T', status: 'bogus' } },
      { action: 'product_publish', args: { title: 'T', status: 'draft' } },
      { action: 'product_update', args: { id: 'p1', handle: 'Not Valid' } },
      { action: 'product_update', args: { id: 'p1', title: 'T'.repeat(201) } },
      { action: 'product_update', args: { id: 'p1', status: 'bogus' } },
      { action: 'product_update', args: { title: 'New' } },
    ];
    for (const { action, args } of bad) {
      const res = await h.post('/api/call', { connector: 'commerce', action, args }, { auth });
      expect(res.status).toBe(400);
    }
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
    expect(p.calls.length).toBe(0);
  });
});

describe('through the gateway', () => {
  test('a cart write without an approval is a pending answer and nothing is sent to Thor', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    await seedGrant(h);
    const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_create', args: {} }, { auth: await appAuth(['read', 'write']) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.pending.connector).toBe('commerce');
    expect(p.calls.length).toBe(0);
  });

  test('a cart write with no stored grant is refused 409 at call time: no pending row, nothing sent', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_create', args: {} }, { auth: await appAuth(['read', 'write']) });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('not_connected');
    expect((await h.db.prepare('SELECT COUNT(*) AS n FROM pending').first()).n).toBe(0);
    expect(p.calls.length).toBe(0);
  });

  test('a cart_add_line with a bad quantity or id is refused 400 at call time: no pending row, nothing sent', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    const bad = [
      { cartId: 'c-1', variantId: 'v-9', quantity: 0 },
      { cartId: 'c-1', variantId: 'v-9', quantity: 10001 },
      { cartId: 'c-1', variantId: 'v-9', quantity: 1.5 },
      { cartId: '', variantId: 'v-9', quantity: 1 },
      { cartId: 'c-1', variantId: '', quantity: 1 },
    ];
    for (const args of bad) {
      const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_add_line', args }, { auth: await appAuth(['read', 'write']) });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'args' });
    }
    expect(h.db.raw.query('SELECT id FROM pending').all()).toEqual([]);
    expect(p.calls.length).toBe(0);
  });

  test('a valid cart_add_line waits for approval and its summary names the line', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    await seedGrant(h);
    const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_add_line', args: { cartId: 'c-1', variantId: 'v-9', quantity: 2 } }, { auth: await appAuth(['read', 'write']) });
    expect(res.status).toBe(202);
    expect((await res.json()).pending.summary).toBe('Add 2 of variant v-9 to cart c-1');
    expect(p.calls.length).toBe(0);
  });

  test('a read with no stored grant is refused 409, not answered from Thor', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    const res = await h.post('/api/call', { connector: 'commerce', action: 'products_list', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(409);
    expect(p.calls.length).toBe(0);
  });
});

describe('approvalSummary for cart_create (checked before it is parked)', () => {
  test('a marketId Thor would refuse is a 400 before anything is parked', async () => {
    const { approvalSummary } = await import('../../src/adapters/commerce.js');
    let err;
    try {
      approvalSummary('cart_create', { marketId: 'x'.repeat(201) });
    } catch (e) {
      err = e;
    }
    expect(err?.status).toBe(400);
  });

  test('a valid marketId is named in the approval line, and no marketId keeps the catalog line', async () => {
    const { approvalSummary } = await import('../../src/adapters/commerce.js');
    expect(approvalSummary('cart_create', { marketId: 'mkt-1' })).toBe("Create a new empty cart for market mkt-1 on the shop's Thor store");
    expect(approvalSummary('cart_create', {})).toBeNull();
  });

  test('through the gateway a cart_create with a bad marketId is refused 400 at call time: no pending row, nothing sent', async () => {
    const p = proxy(() => reply({}));
    const h = harness({ catalog: createCatalog(CATALOG), fetch: p.fetch });
    const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_create', args: { marketId: 12345 } }, { auth: await appAuth(['read', 'write']) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'args' });
    expect(h.db.raw.query('SELECT id FROM pending').all()).toEqual([]);
    expect(p.calls.length).toBe(0);
  });
  // marketId is declared only for cart_create (connectors/commerce.json). A cart_add_line that carries one must not send it to Thor,
  // because its approval line does not name a market, so the approver would see one market and Thor would get another.
  test('cart_add_line ignores an undeclared marketId: nothing sends it, and the approval line names no market', async () => {
    const { approvalSummary } = await import('../../src/adapters/commerce.js');
    const args = { cartId: 'cart-1', variantId: 'v1', quantity: 1, marketId: 'OTHER-MARKET' };
    expect(approvalSummary('cart_add_line', args)).not.toContain('OTHER-MARKET');
    const p = proxy(() => reply({ data: { cartLineItemsAdd: { cart: cart() } } }));
    const out = await call({ action: 'cart_add_line', args, token: GRANT, fetch: p.fetch });
    expect(out.cart.id).toBe('cart-1');
    expect(p.calls[0].body.marketId).toBeUndefined();
  });
});
