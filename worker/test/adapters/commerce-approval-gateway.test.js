// cart_add_line through the gateway (ADR 0005): a write with missing or bad required args is a 400 before any pending row is made,
// so the approver never sees a line with "?" placeholders. A good request parks a pending row with the approval line.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { ENV, appAuth, harness } from '../support.js';

const pendingRows = (h) => h.db.raw.query('SELECT id, action, status, summary FROM pending').all();

describe('cart_add_line checks its args before a person is asked to approve it', () => {
  test('a call missing variantId and quantity is 400 args and creates no pending row', async () => {
    const h = harness({ catalog: createCatalog(CATALOG) });
    const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_add_line', args: { cartId: 'x' } }, { auth: await appAuth(['write']), env: ENV });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'args' });
    expect(pendingRows(h)).toEqual([]);
  });

  test('a quantity out of range or not a whole number is 400 args', async () => {
    const h = harness({ catalog: createCatalog(CATALOG) });
    for (const quantity of [0, 10001, 1.5, '2']) {
      const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_add_line', args: { cartId: 'c1', variantId: 'v1', quantity } }, { auth: await appAuth(['write']), env: ENV });
      expect(res.status).toBe(400);
    }
    expect(pendingRows(h)).toEqual([]);
  });

  test('a complete call is 202 and the pending row carries the approval line with the real values', async () => {
    const h = harness({ catalog: createCatalog(CATALOG) });
    const res = await h.post('/api/call', { connector: 'commerce', action: 'cart_add_line', args: { cartId: 'c1', variantId: 'v1', quantity: 2 } }, { auth: await appAuth(['write']), env: ENV });
    expect(res.status).toBe(202);
    const { pending } = await res.json();
    expect(pending.summary).toBe('Add 2 of variant v1 to cart c1');
    expect(pendingRows(h)).toEqual([{ id: pending.id, action: 'cart_add_line', status: 'waiting', summary: pending.summary }]);
  });
});
