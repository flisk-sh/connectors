// Thor commerce through login.flisk.si (ADR 0106): reads and cart writes with the visitor's storefront grant (kind user-key, sealed in the vault).
// The gateway passes the grant as `token`. It is sent only to login.flisk.si/commerce, never returned, logged or put in an error.
// Thor computes every price; login fills in the store. Shared reader: worker/src/thor-commerce.js.
import { BAD_REQUEST, grantSource, idOk, NOT_FOUND, THOR_QUANTITY_MAX } from '../thor-commerce.js';

export const COMMERCE_BASE = 'https://login.flisk.si/commerce';
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// Each action, run as one Thor operation through the grant.
const ACTIONS = {
  products_list: (src, input) => src.products({ search: input.search, categoryId: input.categoryId, after: input.after }),
  product_get: (src, input) => src.product(input.id),
  product_price: (src, input) => src.price(input.id),
  collections: (src) => src.categoryList(),
  cart_create: (src) => src.cartCreate(),
  cart_add_line: (src, input) => src.cartAddLine({ cartId: input.cartId, variantId: input.variantId, quantity: input.quantity }),
};

// Turns a reader answer into the adapter's result. A refused grant is 401 (the gateway then asks the user to reconnect); bad input is 400.
function settle(out) {
  if (out.notFound) throw Object.assign(new Error(NOT_FOUND), { status: 404 });
  if (!out.error) return out;
  if (out.refused) throw Object.assign(new Error(out.error), { status: 401 });
  if (out.error === BAD_REQUEST) throw bad(out.error);
  throw Object.assign(new Error(out.error), { status: 502 });
}

// Product publish and update (ADR 0106, Decision: product publish shape). Thor's write API is not confirmed, so these never call Thor:
// they answer 501 with the reason. The gateway runs them only after the shop owner's approval (the pending action).
export const UNCONFIRMED = 'thor_write_api_unconfirmed';
const STUBS = new Set(['product_publish', 'product_update']);
const unconfirmed = () => Object.assign(new Error(UNCONFIRMED), { status: 501, body: { error: UNCONFIRMED } });

// The product limits from connectors/commerce.json (product_publish and product_update inputs). Checked at park time so a write
// Thor could never run is refused 400 and not shown to the shop owner for approval.
const HANDLE = /^[a-z0-9-]+$/;
const PRODUCT_STATUS = ['draft', 'active'];
const TITLE_MAX = 200;
const DESCRIPTION_MAX = 5000;
const charsOk = (v, max) => typeof v === 'string' && Array.from(v).length >= 1 && Array.from(v).length <= max;

function checkProduct(action, input) {
  const publish = action === 'product_publish';
  if (!publish && !idOk(input.id)) throw bad(BAD_REQUEST);
  if (publish || input.handle !== undefined) {
    if (typeof input.handle !== 'string' || !HANDLE.test(input.handle)) throw bad(BAD_REQUEST);
  }
  if (publish || input.title !== undefined) {
    if (!charsOk(input.title, TITLE_MAX)) throw bad(BAD_REQUEST);
  }
  if (input.description !== undefined) {
    if (typeof input.description !== 'string' || Array.from(input.description).length > DESCRIPTION_MAX) throw bad(BAD_REQUEST);
  }
  if (publish || input.status !== undefined) {
    if (!PRODUCT_STATUS.includes(input.status)) throw bad(BAD_REQUEST);
  }
}

// The line a person reads before approving a write (stored on the pending record). Pure: it checks the args the way the call
// does and throws 400 for bad args, so a request Thor would refuse is never parked for approval. Other actions use the catalog's template.
export function approvalSummary(action, args) {
  const input = args && typeof args === 'object' ? args : {};
  if (action === 'product_publish' || action === 'product_update') {
    checkProduct(action, input);
    return action === 'product_publish'
      ? `Publish product ${input.title} to the shop's Thor store`
      : `Update product ${input.id} on the shop's Thor store`;
  }
  if (action === 'cart_create') {
    if (input.marketId === undefined) return null;
    if (!idOk(input.marketId)) throw bad(BAD_REQUEST);
    return `Create a new empty cart for market ${input.marketId} on the shop's Thor store`;
  }
  if (action !== 'cart_add_line') return null;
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
  // marketId is declared only for cart_create (connectors/commerce.json). Any other action ignores it, so the approval line for
  // cart_add_line (which does not name a market) matches what Thor is asked to do.
  const market = action === 'cart_create' ? input.marketId : undefined;
  if (market !== undefined && !idOk(market)) throw bad('marketId is not valid');
  const src = grantSource({ fetchImpl, base: COMMERCE_BASE, grant: token, marketId: market });
  return settle(await run(src, input));
}
