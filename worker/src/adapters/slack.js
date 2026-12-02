// Slack (kind oauth, ADR 0105). The user approves once; the gateway passes their token from the vault.
// Actions: search_messages (a user token only), list_channels, post_message (a write: the gateway approves it first).
// Slack answers HTTP 200 with {ok: false, error}; every such answer is an error here, never a success.
// A 429 is reported with its Retry-After delay; nothing is retried inside the Worker request.
// Channel names resolve to ids through conversations.list (paged, cached per token for a few minutes, in memory only).
// Gated: nothing runs unless the Worker env has SLACK_ENABLED set to 'true' (default off, ADR 0105 step 1).
// The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

const API = 'https://slack.com/api';
const TIMEOUT_MS = 5000;
const CHANNEL_TTL_MS = 5 * 60 * 1000;
const MAX_PAGES = 10;
const MAX_QUERY = 200;
const MAX_TEXT = 4000;
const MAX_SHOWN = 1000;

// Slack error codes that mean the token itself is refused: the gateway refreshes once, then asks to reconnect.
const TOKEN_ERRORS = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'missing_scope']);
// Slack error codes caused by the request, so a 400 (the person can fix them).
const INPUT_ERRORS = new Set(['channel_not_found', 'is_archived', 'not_in_channel', 'msg_too_long', 'no_text']);

const fail = (status, message) => Object.assign(new Error(message), { status });

// Channel list per token, in memory only. Keyed by the token so one person never sees another's channels.
const channelCache = new Map();

export const clearSlackCache = () => channelCache.clear();

function text(value, name, max) {
  const s = typeof value === 'string' ? value.trim() : '';
  // Count code points, not UTF-16 units, so an emoji counts as one character.
  if (!s || [...s].length > max) throw fail(400, `${name} must be 1 to ${max} characters`);
  return s;
}

// Characters a reader cannot see, or that change how the text reads (ADR 0005: the approver must read what will be posted).
// Controls other than tab and newline, C1 controls, soft hyphen, Arabic letter mark, Mongolian vowel separator, zero-width
// space and the LRM/RLM marks, bidi overrides and isolates, word joiner and invisible operators, variation selectors,
// BOM, interlinear annotations, and the tag characters. ZWJ and ZWNJ are not here: they join emoji and are allowed.
const HIDDEN_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2028\u2029\u2060-\u206f\ufe00-\ufe0f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;
// The black-flag tag sequence (a flag emoji made of tag characters) is allowed.
const TAG_FLAG = /\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}/gu;
// VS16 after a non-ASCII base is the emoji presentation selector and is allowed; VS16 after ASCII is refused.
const VS16_AFTER_NON_ASCII = /(?<=[^\x00-\x7f])\ufe0f/gu;

// True when a post text holds a character the approver could not see (see HIDDEN_CHARS).
function hasHiddenChars(s) {
  return HIDDEN_CHARS.test(s.replace(TAG_FLAG, '').replace(VS16_AFTER_NON_ASCII, ''));
}

// The text of a post_message: non-empty, within the limit, and free of hidden characters (refused 400 otherwise).
function postText(value) {
  const message = text(value, 'text', MAX_TEXT);
  if (hasHiddenChars(message)) throw fail(400, 'text contains hidden or direction-changing characters that the approver could not see');
  return message;
}

function intIn(value, min, max, fallback, name) {
  if (value === undefined) return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < min || n > max) throw fail(400, `${name} must be a number from ${min} to ${max}`);
  return n;
}

// One Slack Web API call. Throws an Error whose status tells the gateway what to do.
async function slack(fetchImpl, token, endpoint, { params, body } = {}) {
  const url = `${API}/${endpoint}${params ? `?${new URLSearchParams(params)}` : ''}`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (body) headers['content-type'] = 'application/json; charset=utf-8';
  let r;
  try {
    r = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // The bound ran out (AbortSignal.timeout): Slack is slow or hung, a 504 timeout answer, not an unreachable one.
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw fail(504, 'Slack did not answer in time');
    throw fail(502, 'Slack unreachable');
  }
  if (r.status === 429) {
    // A rate limit is a 429 that keeps the Retry-After seconds, so the caller can back off (the gateway passes both through).
    const wait = Math.ceil(Number(r.headers.get('retry-after')));
    const known = Number.isFinite(wait) && wait > 0;
    throw Object.assign(new Error(`Slack rate limit reached; retry in ${known ? wait : 'a few'} seconds`), {
      status: 429,
      retryAfter: known ? String(wait) : '',
    });
  }
  if (r.status === 401) throw fail(401, 'Slack refused the token');
  if (!r.ok) throw fail(502, `Slack HTTP ${r.status}`);
  const j = await r.json().catch(() => null);
  if (!j || typeof j !== 'object') throw fail(502, 'Slack gave no JSON');
  if (j.ok !== true) {
    const code = typeof j.error === 'string' ? j.error.slice(0, 60) : 'unknown_error';
    if (TOKEN_ERRORS.has(code)) throw fail(401, `Slack refused the token (${code})`);
    if (INPUT_ERRORS.has(code)) throw fail(400, `Slack: ${code}`);
    throw fail(502, `Slack error: ${code}`);
  }
  return j;
}

async function searchMessages(args, { fetch: fetchImpl, token }) {
  // search.messages is refused for bot tokens (xoxb-) by Slack; say so before the call.
  if (token.startsWith('xoxb-')) throw fail(400, 'search needs a user token (xoxp-), not a bot token: reconnect Slack as a user');
  const query = text(args.query, 'query', MAX_QUERY);
  const count = intIn(args.count, 1, 20, 10, 'count');
  const j = await slack(fetchImpl, token, 'search.messages', { params: { query, count: String(count), sort: 'timestamp', sort_dir: 'desc' } });
  const matches = Array.isArray(j.messages && j.messages.matches) ? j.messages.matches : [];
  return {
    messages: matches.map((m) => ({
      // Cut by code point, not UTF-16 unit, so an emoji at the limit is never left as a lone surrogate.
      text: typeof m.text === 'string' ? Array.from(m.text).slice(0, MAX_SHOWN).join('') : '',
      user: typeof m.username === 'string' ? m.username : typeof m.user === 'string' ? m.user : null,
      channel: m.channel && typeof m.channel.name === 'string' ? m.channel.name : null,
      ts: typeof m.ts === 'string' ? m.ts : null,
      url: typeof m.permalink === 'string' ? m.permalink : null,
    })),
  };
}

// Every visible channel, paged, cached for a few minutes per token.
async function allChannels(fetchImpl, token) {
  const hit = channelCache.get(token);
  if (hit && Date.now() - hit.at < CHANNEL_TTL_MS) return hit.channels;
  const channels = [];
  let cursor = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200' };
    if (cursor) params.cursor = cursor;
    const j = await slack(fetchImpl, token, 'conversations.list', { params });
    for (const c of Array.isArray(j.channels) ? j.channels : []) {
      if (typeof c.id === 'string' && typeof c.name === 'string') channels.push({ id: c.id, name: c.name });
    }
    cursor = j.response_metadata && typeof j.response_metadata.next_cursor === 'string' ? j.response_metadata.next_cursor : '';
    if (!cursor) break;
  }
  channelCache.set(token, { at: Date.now(), channels });
  return channels;
}

async function listChannels(args, { fetch: fetchImpl, token }) {
  const limit = intIn(args.limit, 1, 200, 100, 'limit');
  const channels = await allChannels(fetchImpl, token);
  return { channels: channels.slice(0, limit) };
}

// "#ops" or "ops" becomes an id through the channel list; an id such as C0123456789 is used as it is.
const CHANNEL_ID = /^[CGD][A-Z0-9]{8,}$/;
const CHANNEL_NAME = /^[a-z0-9_-]{1,80}$/;

// The shape of a channel argument, checked without any network: { id } for an id, { name } (lower case, no #) for a name.
function channelShape(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) throw fail(400, 'channel must be a channel name or id');
  if (CHANNEL_ID.test(s)) return { id: s, name: null };
  const name = s.replace(/^#/, '').toLowerCase();
  if (!CHANNEL_NAME.test(name)) throw fail(400, 'channel must be a name such as #ops or a channel id');
  return { id: null, name };
}

export async function resolveChannel(raw, fetchImpl, token) {
  const shape = channelShape(raw);
  if (shape.id) return { id: shape.id, name: null };
  const found = (await allChannels(fetchImpl, token)).find((c) => c.name === shape.name);
  if (!found) throw fail(400, `no channel named #${shape.name} is visible to this Slack user`);
  return found;
}

// The gateway calls this before a post_message is parked, with the same token the call would use. A #name that is not a visible channel
// is answered 400 here (resolveChannel), so nobody is asked to approve a post that cannot be sent. Other actions need no check.
export async function checkWrite({ action, args, fetch: fetchImpl, token }) {
  if (action !== 'post_message') return;
  const input = args && typeof args === 'object' ? args : {};
  await resolveChannel(input.channel, fetchImpl, token);
}

// The approval line the gateway stores on a pending post_message. Pure: no fetch. The same text and channel checks as the
// call, so a bad request is refused 400 at call time and no row is parked. Other actions return null (the catalog's summary is used).
export function approvalSummary(action, args) {
  if (action !== 'post_message') return null;
  const input = args && typeof args === 'object' ? args : {};
  const message = postText(input.text);
  const shape = channelShape(input.channel);
  const where = shape.name ? `#${shape.name}` : shape.id;
  // The person approving must read what will be posted (ADR 0005): the text itself, one line, clipped by code point.
  const shown = Array.from(message.replace(/[\u0000-\u001f\u007f]/g, ' '));
  const line = shown.length > 200 ? `${shown.slice(0, 200).join('')}… (${shown.length} characters)` : shown.join('');
  return `Post to ${where} in Slack as you: ${line}`;
}

async function postMessage(args, { fetch: fetchImpl, token }) {
  const message = postText(args.text);
  const channel = await resolveChannel(args.channel, fetchImpl, token);
  const j = await slack(fetchImpl, token, 'chat.postMessage', { body: { channel: channel.id, text: message } });
  return {
    channel: { id: typeof j.channel === 'string' ? j.channel : channel.id, name: channel.name },
    ts: typeof j.ts === 'string' ? j.ts : null,
  };
}

// The reason the gateway must refuse this adapter's calls now (503 at call time, never parked for approval), or null when they can run.
export function disabledReason(env) {
  return !env || env.SLACK_ENABLED !== 'true' ? 'Slack is not enabled yet' : null;
}

// The gateway calls this. action is the catalog id; anything else is refused.
export async function call({ action, args, env, fetch: fetchImpl, token }) {
  const reason = disabledReason(env);
  if (reason) throw fail(503, reason);
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { fetch: fetchImpl, token };
  if (action === 'search_messages') return searchMessages(input, ctx);
  if (action === 'list_channels') return listChannels(input, ctx);
  if (action === 'post_message') return postMessage(input, ctx);
  throw fail(400, `unknown slack action: ${action}`);
}
