// Thor's own public Storefront API, read only and anonymous (ADR 0106): no token, no grant, no vault row.
// Each call names its store: slug (the Thor project), storeId, priceChannelId, country and currency, set by the shop's owner.
// The store is checked by thorPreflight before any request. Shared reader and documents: worker/src/thor-commerce.js, worker/src/thor-documents.js.
import { idOk, NOT_FOUND, publicSource, thorPreflight, cursorOk } from '../thor-commerce.js';

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const MAX_SPEC = 50;

// The collection spec is the shop's own list: { name, slug, blurb }. Only those three strings are kept.
function specOf(spec) {
  if (spec === undefined) return [];
  if (!Array.isArray(spec) || spec.length > MAX_SPEC) throw bad('spec must be a list of up to 50 collections');
  return spec.map((x) => {
    if (!x || typeof x.name !== 'string' || !x.name || x.name.length > 120) throw bad('each collection needs a name of 1 to 120 characters');
    return { name: x.name, slug: typeof x.slug === 'string' ? x.slug.slice(0, 120) : '', blurb: typeof x.blurb === 'string' ? x.blurb.slice(0, 300) : '' };
  });
}

const ACTIONS = {
  products_list: (src, input) => src.products({ collection: input.collection, categoryId: input.categoryId, after: input.after, search: input.search, spec: specOf(input.spec) }),
  product_get: (src, input) => src.product(input.id),
  product_price: (src, input) => src.price(input.id),
  collections: (src, input) => src.collections(specOf(input.spec)),
};

function settle(out) {
  if (out.notFound) throw Object.assign(new Error(NOT_FOUND), { status: 404 });
  if (!out.error) return out;
  if (out.error === 'That request is not valid.') throw bad(out.error);
  throw Object.assign(new Error(out.error), { status: 502 });
}

export async function call({ action, args, fetch: fetchImpl }) {
  const input = args && typeof args === 'object' ? args : {};
  const run = ACTIONS[action];
  if (!run) throw bad(`unknown storefront action: ${action}`);
  const pre = thorPreflight({ slug: input.slug, storeId: input.storeId, priceChannelId: input.priceChannelId, country: input.country, currency: input.currency });
  if (!pre.ok) throw bad(pre.message);
  if (input.collection !== undefined && (typeof input.collection !== 'string' || input.collection.length > 120)) throw bad('collection must be a slug of up to 120 characters');
  if (input.categoryId !== undefined && !idOk(input.categoryId)) throw bad('categoryId is not valid');
  if (input.after !== undefined && !cursorOk(input.after)) throw bad('after is not a valid cursor');
  if (input.search !== undefined && typeof input.search !== 'string') throw bad('search must be text');
  return settle(await run(publicSource({ fetchImpl, pre }), input));
}
