// Thor's Storefront reader, ported from chat's src/shop-source.js (ADR 0106). Two paths share it:
//   grantSource   Thor through login.flisk.si's /commerce proxy, with the visitor's storefront grant (the commerce adapter).
//   publicSource  Thor's own Storefront API, anonymous, with the store ids the shop owner set (the thor-storefront adapter).
// Every reader method answers a plain object and never throws; a failure is { error: '<one short sentence>' }.
// Thor computes every price and total. This file only writes the numbers Thor sent down as text. It never adds,
// multiplies or taxes, and a money value it cannot read gives '' (no price) rather than a guessed one.
import { THOR_DOCUMENTS } from './thor-documents.js';

export const TIMEOUT_MS = 12000;
export const MAX_RESPONSE_BYTES = 512 * 1024;
// The reference ProductGrid asks for first:24 and takes no page-size variable, so Thor decides the page; this only bounds what one page shows.
export const MAX_PAGE_ITEMS = 24;
export const OPERATIONS = ['ProductGrid', 'ProductDetail', 'ProductPrice', 'CartCreate', 'CartAddLine'];
export const THOR_HOST = 'https://api.thorcommerce.io';
export const CHECKOUT_HOST = 'thorcommerce.io';
export const PROTECTED_NOTICE = 'This store is protected; connecting protected stores is not available yet.';
export const BAD_REQUEST = 'That request is not valid.';
// The sentence for a product Thor answers as null (it is not in the store): a 404 not_found, never an upstream outage.
export const NOT_FOUND = 'This product is no longer available.';
// The most units one cart line may ask for (the capability's quantity range is 1 to this).
export const THOR_QUANTITY_MAX = 10000;

// An id is any non-empty string of up to 200 characters and a cursor one of up to 500, with no control characters. Thor's ids and
// cursors are opaque (base64 with '=', JSON, '|'), so their characters are not judged here. Lengths count characters (code points,
// as Array.from does), not UTF-16 units: an astral character such as an emoji is one character, not two.
const NO_CONTROL = /^[^\u0000-\u001f\u007f]+$/;
const charCount = (v) => Array.from(v).length;
export const idOk = (v) => typeof v === 'string' && charCount(v) >= 1 && charCount(v) <= 200 && NO_CONTROL.test(v);
export const cursorOk = (v) => typeof v === 'string' && charCount(v) >= 1 && charCount(v) <= 500 && NO_CONTROL.test(v);
// Upstream text is shown to a person or a model, so the characters gateway.js's approval-line sanitizer removes (C0 and C1 controls,
// zero-width marks, bidi overrides and isolates, line separators, BOM) become spaces here too: a reversed or spoofed name cannot get through.
const UNSAFE_TEXT_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;
const clip = (s, n) => String(s ?? '').replace(UNSAFE_TEXT_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const https = (u) => {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' ? x.href : '';
  } catch {
    return '';
  }
};

// The one sentence a reader answers when Thor's answer has a shape it cannot read. The readers never throw: they catch Unreadable.
const UNREADABLE = 'The store answer could not be read.';
class Unreadable extends Error {}
const unreadable = (e) => {
  if (e instanceof Unreadable) return { error: UNREADABLE };
  throw e;
};
// A Thor list (a nodes value): absent or null is an empty list; any other non-array is a bad answer.
const nodesOf = (x) => {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) throw new Unreadable();
  return x;
};

// Thor's money is { centAmount, currencyCode, fractionDigits }. This writes that number down for a person to read, with fractionDigits
// as Thor gave it (0 to 20). Any other value gives '' (no price, so the product cannot be bought): a wrong price is worse than none.
export function moneyText(m) {
  if (!m || !Number.isSafeInteger(m.centAmount) || typeof m.currencyCode !== 'string') return '';
  if (!Number.isInteger(m.fractionDigits) || m.fractionDigits < 0 || m.fractionDigits > 20) return '';
  // Built from the integer digits, not a float division: a float loses the last digit above 2^53 / 2 (about 4.5e15 cents).
  const digits = m.fractionDigits;
  const cents = BigInt(m.centAmount);
  const magnitude = (cents < 0n ? -cents : cents).toString().padStart(digits + 1, '0');
  const whole = magnitude.slice(0, magnitude.length - digits);
  const fraction = magnitude.slice(magnitude.length - digits);
  const amount = `${cents < 0n ? '-' : ''}${whole}${digits ? `.${fraction}` : ''}`;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: m.currencyCode, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount);
  } catch {
    return `${amount} ${clip(m.currencyCode, 8)}`;
  }
}

// Reads an answer body but never more than MAX_RESPONSE_BYTES: the content-length is checked first, then the body is read in pieces and
// the read is cancelled as soon as the cap is passed. Answers { text } or { error }.
export async function readCapped(res) {
  const tooBig = { error: 'The store answer was too large.' };
  if (Number(res.headers?.get?.('content-length') || 0) > MAX_RESPONSE_BYTES) return tooBig;
  try {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const text = await res.text();
      return text.length > MAX_RESPONSE_BYTES ? tooBig : { text };
    }
    const reader = res.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return tooBig;
      }
      parts.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.byteLength;
    }
    return { text: new TextDecoder().decode(all) };
  } catch {
    return { error: 'The store answer could not be read.' };
  }
}

// ---- reading Thor's objects ----
// A quantity rule number is forwarded only when it is a safe integer; anything else (an object, a string, a fraction) is null.
const ruleNumber = (n) => (Number.isSafeInteger(n) ? n : null);
// A variant can be bought only with a price and availableForSale not false (the reference storefront's canAdd).
function variantOf(v) {
  if (!v || typeof v.id !== 'string' || !idOk(v.id)) return null;
  const rule = v.quantityRule;
  const priceText = moneyText(v.price?.value);
  return {
    id: v.id,
    name: clip(v.name, 120),
    image: https(v.image?.src),
    imageAlt: clip(v.image?.altText, 120),
    priceText,
    available: !!priceText && v.availability?.availableForSale !== false,
    ...(rule ? { min: ruleNumber(rule.minimum), max: ruleNumber(rule.maximum), step: ruleNumber(rule.increment) } : {}),
  };
}

// The hero variant comes first, as in the reference, so the price a tile shows is the price the product page starts on.
function productOf(p) {
  if (!p || !idOk(p.id)) return null;
  const hero = variantOf(p.heroVariant);
  const rest = nodesOf(p.variants?.nodes).map(variantOf).filter(Boolean);
  const variants = (hero ? [hero, ...rest.filter((v) => v.id !== hero.id)] : rest).slice(0, 100);
  const first = variants[0];
  return {
    id: p.id,
    handle: p.id,
    name: clip(p.name, 160),
    description: clip(p.description, 1200),
    image: first?.image || '',
    imageAlt: first?.imageAlt || '',
    priceText: first?.priceText || '',
    variants,
    categories: nodesOf(p.categories?.nodes).map((c) => ({ id: c.id, name: clip(c.name, 60) })).filter((c) => idOk(c.id)),
  };
}

// The cart exactly as Thor answered it, written down as text. checkout() decides which checkoutUrl may be kept ('' drops the button).
function cartOf(c, checkout) {
  if (!c || !idOk(c.id)) return null;
  return {
    id: c.id,
    currency: clip(c.currency, 8),
    checkoutUrl: checkout(c.checkoutUrl),
    totalText: moneyText(c.total),
    subtotalText: moneyText(c.subtotal),
    lines: nodesOf(c.lineItems?.nodes).slice(0, 100).map((l) => ({
      id: clip(l.id, 200),
      productName: clip(l.productName, 160),
      variantName: clip(l.variantName, 120),
      quantity: Number.isSafeInteger(l.quantity) ? l.quantity : 0,
      totalText: moneyText(l.total),
      unitPriceText: moneyText(l.unitPrice?.value),
      image: https(l.variant?.image?.src),
    })),
  };
}

// The variables each operation accepts (the reference BFF's per-operation schemas). Anything else is refused before a request is made.
const VARIABLES = {
  ProductGrid: (v) => {
    const out = {};
    if (v.search !== undefined && v.search !== '') {
      if (typeof v.search !== 'string' || charCount(v.search) > 200) return null;
      out.search = v.search;
    }
    if (v.categoryId !== undefined && v.categoryId !== '') {
      if (!idOk(v.categoryId)) return null;
      out.categoryId = v.categoryId;
    }
    if (v.after !== undefined && v.after !== '') {
      if (!cursorOk(v.after)) return null;
      out.after = v.after;
    }
    return out;
  },
  ProductDetail: (v) => (idOk(v.id) ? { id: v.id } : null),
  ProductPrice: (v) => (idOk(v.id) ? { id: v.id } : null),
  CartCreate: () => ({}),
  CartAddLine: (v) =>
    idOk(v.cartId) && idOk(v.variantId) && Number.isSafeInteger(v.quantity) && v.quantity >= 1 && v.quantity <= THOR_QUANTITY_MAX
      ? { cartId: v.cartId, variantId: v.variantId, quantity: v.quantity }
      : null,
};

// The Thor variables for a checked operation, as the reference BFF builds them. ctx is { storeId, priceChannelId, country, currency }.
// Search text is quoted with JSON.stringify so user text cannot add Thor filter expressions.
export function thorVariables(operation, ctx, v) {
  if (operation === 'CartCreate') return { input: { storeId: ctx.storeId, priceChannelId: ctx.priceChannelId, currency: ctx.currency, countryCode: ctx.country } };
  if (operation === 'CartAddLine') return { input: { cartId: v.cartId, lineItems: [{ variantId: v.variantId, quantity: v.quantity }] } };
  const base = { storeId: ctx.storeId, priceChannelId: ctx.priceChannelId, priceCountry: ctx.country, priceCurrency: ctx.currency };
  if (operation === 'ProductGrid') {
    const query = [v.search ? JSON.stringify(v.search) : '', v.categoryId ? `category_id:${JSON.stringify(v.categoryId)}` : ''].filter(Boolean).join(' AND ');
    return { ...base, query: query || null, after: v.after ?? null };
  }
  return { ...base, id: v.id };
}

// Only Thor's own hosted checkout: https, no userinfo, host thorcommerce.io or a subdomain of it. Anything else gives '' (no Checkout button).
export function thorCheckoutUrl(u) {
  try {
    const x = new URL(String(u));
    if (x.protocol !== 'https:' || x.username || x.password) return '';
    return x.hostname === CHECKOUT_HOST || x.hostname.endsWith(`.${CHECKOUT_HOST}`) ? x.href : '';
  } catch {
    return '';
  }
}

// The reader both Thor paths share. call(operation, variables) answers { data } or { error }; it is the only part that differs.
// A refused grant comes back as { error, refused: true } so the adapter can answer 401 (the gateway then asks for a reconnect).
function sourceOver(call, { checkout, redact = (s) => String(s) } = {}) {
  let cats = null;
  const categories = async () => {
    if (cats) return cats;
    const r = await call('ProductGrid', {});
    if (r.error) return r;
    try {
      cats = nodesOf(r.data?.categories?.nodes).filter((c) => idOk(c?.id)).map((c) => ({ id: c.id, name: clip(c.name, 60) }));
    } catch (e) {
      return unreadable(e);
    }
    return cats;
  };
  const grid = (r) => {
    const g = r.data?.products;
    try {
      const nodes = nodesOf(g?.nodes).map(productOf).filter(Boolean).slice(0, MAX_PAGE_ITEMS);
      const end = cursorOk(g?.pageInfo?.endCursor) ? g.pageInfo.endCursor : null;
      return { products: nodes, pageInfo: { hasNext: g?.pageInfo?.hasNextPage === true && !!end, endCursor: end } };
    } catch (e) {
      return unreadable(e);
    }
  };
  const one = async (operation, id) => {
    const r = await call(operation, { id });
    if (r.error) return r;
    let p;
    try {
      p = productOf(r.data?.product);
    } catch (e) {
      return unreadable(e);
    }
    // Thor answered a null product: the reader reports that as notFound (the adapters settle it as a 404), not as an upstream error.
    return p ? { product: p } : { notFound: true };
  };
  const cartAnswer = (out, fail) => {
    // Every error message, each trimmed (a blank one becomes the fallback sentence) and joined with a space, as the reference does.
    if (Array.isArray(out?.errors) && out.errors.length) {
      return { error: clip(redact(out.errors.map((e) => (typeof e?.message === 'string' && e.message.trim()) || fail).join(' ')), 300) };
    }
    let cart;
    try {
      cart = cartOf(out?.cart, checkout);
    } catch (e) {
      return unreadable(e);
    }
    return cart ? { cart } : { error: fail };
  };
  return {
    live: true,
    // The shop's collections: each spec entry matched by name to one of Thor's categories (the Storefront schema has categories only),
    // then every Thor category no spec entry matched, so a category is never hidden from the caller (an empty spec lists them all).
    collections: async (spec = []) => {
      const c = await categories();
      if (c.error) return c;
      const matched = spec.map((x) => ({ ...x, categoryId: c.find((k) => k.name.toLowerCase() === x.name.toLowerCase())?.id || null }));
      const used = new Set(matched.map((m) => m.categoryId).filter(Boolean));
      const unmatched = c.filter((k) => !used.has(k.id)).map((k) => ({ name: k.name, slug: '', blurb: '', categoryId: k.id }));
      return [...matched, ...unmatched];
    },
    // Thor's categories as { id, name } with no spec (the login grant has no shop spec), for the commerce adapter's collections action.
    categoryList: () => categories(),
    // A page of products. Either a categoryId, or a collection slug that maps through spec to a Thor category by name.
    products: async ({ collection, categoryId, after, search, spec = [] } = {}) => {
      const vars = {};
      if (collection) {
        const want = spec.find((x) => x.slug === collection);
        const c = await categories();
        if (c.error) return c;
        const id = want && c.find((k) => k.name.toLowerCase() === want.name.toLowerCase())?.id;
        if (!id) return { products: [], pageInfo: { hasNext: false, endCursor: null }, note: 'No category in this store matches that collection yet.' };
        vars.categoryId = id;
      } else if (categoryId) {
        vars.categoryId = categoryId;
      }
      if (after) vars.after = after;
      if (search) vars.search = search;
      const r = await call('ProductGrid', vars);
      return r.error ? r : grid(r);
    },
    // The handle is Thor's product id (ProductDetail takes $id).
    product: (handle) => one('ProductDetail', handle),
    // Re-reads the price Thor currently gives for a product (the ProductPrice operation).
    price: (id) => one('ProductPrice', id),
    cartCreate: async () => {
      const r = await call('CartCreate', {});
      return r.error ? r : cartAnswer(r.data?.cartCreate, 'The cart could not be made.');
    },
    cartAddLine: async (v) => {
      const r = await call('CartAddLine', v || {});
      return r.error ? r : cartAnswer(r.data?.cartLineItemsAdd, 'The cart could not be updated.');
    },
  };
}

// ---- Thor through login.flisk.si's /commerce proxy (a storefront grant) ----
// base: https://login.flisk.si/commerce. The proxy speaks the reference BFF's protocol: { operation, variables, marketId } in, { data } out.
// The store ids are filled in by the proxy, which holds the grant's store; this only sends the caller's checked variables.
export function grantSource({ fetchImpl = fetch, base, grant, marketId } = {}) {
  const redact = (s) => (grant ? String(s).split(grant).join('') : String(s));
  async function call(operation, variables) {
    if (!grant) return { error: 'This shop is not connected to a store yet.' };
    if (!OPERATIONS.includes(operation)) return { error: 'That store action is not allowed.' };
    const vars = VARIABLES[operation](variables || {});
    if (!vars) return { error: BAD_REQUEST };
    let res;
    try {
      res = await fetchImpl(`${base}/storefront/graphql`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${grant}`, 'user-agent': 'flisk-connectors' },
        body: JSON.stringify({ operation, variables: vars, ...(marketId ? { marketId } : {}) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { error: 'The store did not answer just now. Try again in a minute.' };
    }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { error: 'The store answered with a redirect, which is refused.' };
    if (res.status === 401 || res.status === 403) return { error: 'The store connection was refused. Connect the store again.', refused: true };
    if (!res.ok) return { error: `The store could not answer just now (${res.status}).` };
    const body = await readCapped(res);
    if (body.error) return { error: body.error };
    let j;
    try {
      j = JSON.parse(body.text);
    } catch {
      return { error: 'The store answer could not be read.' };
    }
    const { extensions: _dropped, ...rest } = j && typeof j === 'object' ? j : {};
    if (rest.error) return { error: clip(redact(rest.error.message ?? 'The store could not complete this request.'), 120) };
    if (Array.isArray(rest.errors) && rest.errors.length) {
      return { error: clip(redact(rest.errors[0]?.message ?? 'The store could not complete this request.'), 120) };
    }
    return { data: rest.data ?? null };
  }
  return sourceOver(call, { checkout: thorCheckoutUrl, redact });
}

// ---- Thor's own Storefront API, anonymous (the same documents as the reference storefront) ----
// The store ids come from the shop's owner and are checked here by thorPreflight. No token is ever sent.
export const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

// Modelled on the reference's readConfig, for one store. { ok: true, endpoint, ctx } or { ok: false, code, message }.
export function thorPreflight(store) {
  const bad = (code, message) => ({ ok: false, code, message });
  if (!store || typeof store !== 'object') return bad('THOR_STOREFRONT_URL_REQUIRED', 'Set the Thor project slug.');
  if (typeof store.slug !== 'string' || !SLUG.test(store.slug)) {
    return bad(store.slug ? 'THOR_STOREFRONT_URL_INVALID' : 'THOR_STOREFRONT_URL_REQUIRED', 'The Thor project slug must be lower-case letters, digits and dashes.');
  }
  const endpoint = `${THOR_HOST}/${store.slug}/storefront/graphql`;
  if (typeof store.storeId !== 'string' || !store.storeId) return bad('THOR_STORE_ID_REQUIRED', 'Set the Thor store id.');
  if (!ID.test(store.storeId)) return bad('THOR_STORE_ID_INVALID', 'The store id may hold letters, digits, dashes and underscores only (up to 64).');
  if (typeof store.priceChannelId !== 'string' || !store.priceChannelId) return bad('THOR_CHANNEL_REQUIRED', 'Set the Thor price channel id.');
  if (!ID.test(store.priceChannelId)) return bad('THOR_CHANNEL_INVALID', 'The price channel id may hold letters, digits, dashes and underscores only (up to 64).');
  if (typeof store.country !== 'string' || !/^[A-Z]{2}$/.test(store.country) || typeof store.currency !== 'string' || !/^[A-Z]{3}$/.test(store.currency)) {
    return bad('THOR_CONTEXT_INVALID', 'The country must be two capital letters and the currency three.');
  }
  return { ok: true, endpoint, ctx: { storeId: store.storeId, priceChannelId: store.priceChannelId, country: store.country, currency: store.currency } };
}

// pre: a passing thorPreflight() result. Protected stores (HTTP 401/403, or an auth error code) answer PROTECTED_NOTICE.
export function publicSource({ fetchImpl = fetch, pre } = {}) {
  // Only a machine-readable auth code counts. The error text is never read for words like "token": "Invalid cursor token" is not a protected store.
  const looksProtected = (errs) => errs.some((e) => /^(UNAUTHENTICATED|UNAUTHORIZED|UNAUTHORISED|FORBIDDEN)$/i.test(String(e?.extensions?.code ?? '')));
  async function call(operation, variables) {
    if (!pre || !pre.ok) return { error: 'This shop is not connected to a store yet.' };
    if (!THOR_DOCUMENTS[operation]) return { error: 'That store action is not allowed.' };
    const vars = VARIABLES[operation](variables || {});
    if (!vars) return { error: BAD_REQUEST };
    let res;
    try {
      res = await fetchImpl(pre.endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'flisk-connectors' },
        body: JSON.stringify({ query: THOR_DOCUMENTS[operation], operationName: operation, variables: thorVariables(operation, pre.ctx, vars) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { error: 'The store did not answer just now. Try again in a minute.' };
    }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return { error: 'The store answered with a redirect, which is refused.' };
    if (res.status === 401 || res.status === 403) return { error: PROTECTED_NOTICE, protected: true };
    if (!res.ok) return { error: `The store could not answer just now (${res.status}).` };
    const body = await readCapped(res);
    if (body.error) return { error: body.error };
    let j;
    try {
      j = JSON.parse(body.text);
    } catch {
      return { error: 'The store answer could not be read.' };
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { error: 'The store answer could not be read.' };
    // As the reference does: any GraphQL error fails the operation with one fixed sentence, and extensions never get through.
    if (Array.isArray(j.errors) && j.errors.length) {
      return looksProtected(j.errors) ? { error: PROTECTED_NOTICE, protected: true } : { error: 'The store could not resolve this request for its market.' };
    }
    if (!j.data || typeof j.data !== 'object' || Array.isArray(j.data)) return { error: 'The store answer could not be read.' };
    return { data: j.data };
  }
  return sourceOver(call, { checkout: thorCheckoutUrl });
}
