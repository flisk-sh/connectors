// Thor commerce through login.flisk.si (ADR 0106): reads and cart writes with the visitor's storefront grant (kind user-key, sealed in the vault).
// The gateway passes the grant as `token`. It is sent only to login.flisk.si/commerce, never returned, logged or put in an error.
// Thor computes every price; login fills in the store. Shared reader: worker/src/thor-commerce.js.
import { BAD_REQUEST, grantSource, idOk, THOR_QUANTITY_MAX } from '../thor-commerce.js';

export const COMMERCE_BASE = 'https://login.flisk.si/commerce';
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// Each action, run as one Thor operation through the grant.
const ACTIONS = {
  products_list: (src, input) => src.products({ search: input.search, categoryId: input.categoryId, after: input.after }),
  product_get: (src, input) => src.product(input.id),
  product_price: (src, input) => src.price(input.id),
  cart_create: (src) => src.cartCreate(),
  cart_add_line: (src, input) => src.cartAddLine({ cartId: input.cartId, variantId: input.variantId, quantity: input.quantity }),
};

// Turns a reader answer into the adapter's result. A refused grant is 401 (the gateway then asks the user to reconnect); bad input is 400.
function settle(out) {
  if (!out.error) return out;
  if (out.refused) throw Object.assign(new Error(out.error), { status: 401 });
  if (out.error === BAD_REQUEST) throw bad(out.error);
  throw Object.assign(new Error(out.error), { status: 502 });
}

// The line a person reads before approving a cart write (stored on the pending record). It checks the args the way the call does and
// throws 400 for bad args, so a cart_add_line with a missing variantId or quantity is never parked for approval with "?" in it.
// Other actions return null: the catalog's summary template is used for them.
export function approvalSummary(action, args) {
  if (action !== 'cart_add_line') return null;
  const input = args && typeof args === 'object' ? args : {};
  if (!idOk(input.cartId)) throw bad('cartId is required: the cart id from cart_create');
  if (!idOk(input.variantId)) throw bad('variantId is required: the product variant id');
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 10000) {
    throw bad('quantity is required: a whole number from 1 to 10000');
  }
  return `Add ${input.quantity} of variant ${input.variantId} to cart ${input.cartId}`;
}

// Product publish and update (ADR 0106, Decision: product publish shape). Thor's write API is not confirmed, so these never call Thor:
// they answer 501 with the reason. The gateway runs them only after the shop owner's approval (the pending action).
export const UNCONFIRMED = 'thor_write_api_unconfirmed';
const STUBS = new Set(['product_publish', 'product_update']);
const unconfirmed = () => Object.assign(new Error(UNCONFIRMED), { status: 501, body: { error: UNCONFIRMED } });

// The line a person reads before approving a cart write (stored on the pending record). Pure: it checks the args the way the call
// does and throws 400 for bad args, so a request Thor would refuse is never parked for approval. Other actions use the catalog's template.
export function approvalSummary(action, args) {
  if (action !== 'cart_add_line') return null;
  const input = args && typeof args === 'object' ? args : {};
  const q = input.quantity;
  if (!idOk(input.cartId) || !idOk(input.variantId) || !Number.isSafeInteger(q) || q < 1 || q > THOR_QUANTITY_MAX) {
    throw bad(BAD_REQUEST);
  }
  return `Add ${q} of variant ${input.variantId} to cart ${input.cartId}`;
}

export async function call({ action, args, token, fetch: fetchImpl }) {
  if (STUBS.has(action)) throw unconfirmed();
  const input = args && typeof args === 'object' ? args : {};
  const run = ACTIONS[action];
  if (!run) throw bad(`unknown commerce action: ${action}`);
  if (!token) throw bad('This shop is not connected to a store yet.');
  if (input.marketId !== undefined && !idOk(input.marketId)) throw bad('marketId is not valid');
  const src = grantSource({ fetchImpl, base: COMMERCE_BASE, grant: token, marketId: input.marketId });
  return settle(await run(src, input));
}
