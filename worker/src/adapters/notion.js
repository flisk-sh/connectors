// Notion (kind oauth, ADR 0104). The person shares pages with the Flisk integration; the gateway passes their token.
// Actions: search (POST /v1/search, read) and create-page (POST /v1/pages, write: the gateway holds it for approval).
// Notion-Version is pinned: 2022-06-28 (an external API version, not verified against this repo).
// object_not_found means the page is not shared with the integration: a plain 400 that chat can show.
// 401 makes the gateway refresh once, then ask for a reconnect. 429 and other errors are plain upstream errors.
// Gated: nothing runs unless the Worker env has NOTION_ENABLED set to 'true' (default off, ADR 0104 step 2).
// The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

const API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const TIMEOUT_MS = 5000;
const MAX_TEXT = 200;
const PAGE_SIZE = 10;

const fail = (status, message) => Object.assign(new Error(message), { status });

function text(value, name) {
  const s = typeof value === 'string' ? value.trim() : '';
  // Length counts characters (code points), so an emoji is one character, not two UTF-16 units.
  if (!s || Array.from(s).length > MAX_TEXT) throw fail(400, `${name} must be 1 to ${MAX_TEXT} characters`);
  return s;
}

// A Notion id (32 hex digits, with or without the dashes).
const ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

// Characters a person cannot see as text: C0 and C1 controls, DEL, bidi overrides and isolates, zero-width and line/paragraph
// separators, the word joiner and the BOM. Each becomes a space in a search title, so the model never reads a hidden or reversed run.
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;
// A search title from upstream is cleaned, then clipped to MAX_TEXT characters (code points, so an emoji is never split).
const clipTitle = (s) => Array.from(s.replace(UNSEEN, ' ')).slice(0, MAX_TEXT).join('').trim();

// The plain title of a Notion page or database. A page keeps it in its title property; a database in `title`.
export function plainTitle(item) {
  const list = item?.object === 'database' ? item.title : Object.values(item?.properties || {}).find((p) => p?.type === 'title')?.title;
  return clipTitle(Array.isArray(list) ? list.map((t) => (typeof t?.plain_text === 'string' ? t.plain_text : '')).join('') : '');
}

// One search result as the gateway answers it.
export function toResult(item) {
  return {
    id: typeof item?.id === 'string' ? item.id : '',
    type: typeof item?.object === 'string' ? item.object : '',
    title: plainTitle(item),
    url: typeof item?.url === 'string' ? item.url : null,
    lastEditedTime: typeof item?.last_edited_time === 'string' ? item.last_edited_time : null,
  };
}

// One request to the Notion API. Throws an Error whose status tells the gateway what to do.
async function notion(fetchImpl, token, path, body) {
  let r;
  try {
    r = await fetchImpl(`${API}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'notion-version': NOTION_VERSION,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw fail(502, 'Notion unreachable');
  }
  const j = await r.json().catch(() => null);
  if (r.ok) {
    if (!j || typeof j !== 'object') throw fail(502, 'Notion gave no JSON');
    return j;
  }
  if (j?.code === 'object_not_found') throw fail(400, 'That page is not shared with the Flisk integration yet');
  if (r.status === 401) throw fail(401, 'Notion refused the token');
  if (r.status === 429) throw fail(502, 'Notion rate limit reached; try again later');
  throw fail(502, `Notion HTTP ${r.status}${j?.code ? ` (${j.code})` : ''}`);
}

async function search(args, { fetch: fetchImpl, token }) {
  const query = text(args.query, 'query');
  const j = await notion(fetchImpl, token, '/search', {
    query,
    page_size: PAGE_SIZE,
    sort: { direction: 'descending', timestamp: 'last_edited_time' },
  });
  const results = Array.isArray(j.results) ? j.results : [];
  return { results: results.map(toResult) };
}

// The checks a create-page call makes on its args, shared by the call path and approvalSummary so a bad request is refused 400
// at call time and never parked for approval. parentId is '' when no parent is named (absent or null).
// Characters a person cannot see as text: C0, DEL and C1 controls, bidi overrides and isolates, zero-width and line/paragraph
// separators, the word joiner and the BOM. This is the set gateway.js replaces in an approval line (UNSAFE_SUMMARY_CHARS).
// Here they become spaces before the length check and before the title is sent, so the approval line and the title Notion
// receives are one string. Left in, a bidi override would show the page with reversed text the person never approved.
function createPageArgs(args) {
  const title = text(typeof args.title === 'string' ? args.title.replace(UNSEEN, ' ') : args.title, 'title');
  const parentId = args.parentPageId == null ? '' : String(args.parentPageId).trim();
  if (parentId && !ID.test(parentId)) throw fail(400, 'parentPageId must be a Notion page id');
  return { title, parentId };
}

// The line a person reads before approving a create-page (stored on the pending record, ADR 0110). Pure: no fetch. Bad args throw
// 400 (status) so the gateway answers 400 and never parks them. Other actions return null (the catalog's summary is used).
// The title in the approval line, quoted. A double quote or a backslash in the title is written as an escape (\u0022 for a quote), so the
// only quote marks on the line are the two around the title and a title cannot read as a second parent.
const quoteTitle = (title) => `"${title.replace(/[\\"]/g, (c) => (c === '\\' ? '\\\\' : '\\u0022'))}"`;

export function approvalSummary(action, args) {
  if (action !== 'create-page') return null;
  const { title, parentId } = createPageArgs(args && typeof args === 'object' ? args : {});
  const where = parentId ? `under page ${parentId}` : 'under the first page shared with the Flisk integration';
  return `Create a Notion page titled ${quoteTitle(title)} ${where}`;
}

// A write: the gateway runs it only after the person approves the pending action.
async function createPage(args, { fetch: fetchImpl, token }) {
  const { title, parentId: named } = createPageArgs(args);
  let parentId = named;
  if (!parentId) {
    // No parent named: the first page the person shared with the integration.
    const found = await notion(fetchImpl, token, '/search', { query: '', page_size: 1, filter: { property: 'object', value: 'page' } });
    parentId = Array.isArray(found.results) && found.results[0] ? String(found.results[0].id || '') : '';
    if (!parentId) throw fail(400, 'No page is shared with the Flisk integration yet');
  }
  const page = await notion(fetchImpl, token, '/pages', {
    parent: { page_id: parentId },
    properties: { title: { title: [{ text: { content: title } }] } },
  });
  return { id: String(page.id || ''), url: typeof page.url === 'string' ? page.url : null, title };
}

// The gateway calls this. action is the catalog id; anything else is refused.
// The reason the gateway must refuse this adapter's calls now (503 at call time, never parked for approval), or null when they can run.
export function disabledReason(env) {
  return !env || env.NOTION_ENABLED !== 'true' ? 'Notion is not enabled yet' : null;
}

export async function call({ action, args, env, fetch: fetchImpl, token }) {
  const reason = disabledReason(env);
  if (reason) throw fail(503, reason);
  if (!token) throw fail(401, 'Notion needs a connection');
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { fetch: fetchImpl, token };
  if (action === 'search') return search(input, ctx);
  if (action === 'create-page') return createPage(input, ctx);
  throw fail(400, `unknown notion action: ${action}`);
}
