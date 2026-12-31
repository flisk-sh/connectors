// The gateway: POST /api/call, POST /api/pending/<id>/approve or /refuse, and POST /mcp (five tools).
// Every answer is wrapped as {"untrusted": true, "source": "<connector>", "data": ...} when it carries upstream data.
// Read actions run now. Write and spend actions only create a pending row; a human-approved call runs them once.
//
// How an action runs (transportOf), first match wins:
//   adapter  an adapter exists for the connector: worker/src/adapters/<name>.js (see README "Adapters")
//   mcp      kind oauth and the action names an mcpTool on the connector's MCP server
//   http     kind none, a read, and "http" is "GET https://..." (an absolute catalog URL, {param} filled from args)
//   none     anything else: 501 not wired yet

import { HIDDEN_CHARS } from './unsafe-chars.js';
import { isListedApp, mayCall } from './app-policy.js';
import { overDailyLimit, recordCall } from './agents.js';
import { encodeUtf8, bytesToB64url } from './base64url.js';
import { ConnectionError, readToken } from './oauth.js';
import { runTool, toolFailure, withDeadline } from './upstream.js';
import { listConnections } from './connections.js';
import { carriesFiles, forgetFiles } from './github-access.js';
import { wroteRow } from './github-id.js';
import { connectorEnabled, platformConfigured, publicCapabilities } from './catalog.js';
import { json, MAX_REQUEST_BYTES, NO_STORE, SIGN_IN, readCappedText, readJsonBody } from './http.js';
import { loadGrant, markNeedsReconnect, vaultKey } from './vault.js';
import { ADAPTERS } from './adapters.generated.js';
import { createLimiter, parseLimit } from './rate-limit.js';

export const PENDING_TTL_SECONDS = 600;
const MUTATION = /\b(mutation|subscription)\b/i;
const ACCESS_SCOPES = { read: 'read', write: 'write', spend: 'spend' };
const HTTP_GET = /^GET (https:\/\/\S+)$/;
// The most upstream body bytes the generic GET transport reads. A larger body is refused with a 502, never truncated.
const HTTP_RESULT_LIMIT = 200_000;
// The longest URL the generic GET transport sends. A longer one is the caller's oversized input, refused before any fetch.
export const HTTP_URL_LIMIT = 8192;
// The generic GET transport gives the upstream this long to answer; past it the caller gets a 504, never a hang.
const HTTP_TIMEOUT_MS = 10000;

// Keyless public connectors (ADR 0107, ADR 0109): their calls are rate limited per client IP and per app. Value: the env prefix
// of the limits, e.g. MAPS_RATE_PER_IP_PER_MIN and MAPS_RATE_PER_APP_PER_MIN. A non-numeric or <= 0 value uses the default.
// thor-storefront is anonymous too (ADR 0106): each read is a call to Thor's public API, so a guest is limited like maps.
export const RATE_LIMITED = Object.freeze({ maps: 'MAPS', ranker: 'RANKER', weather: 'WEATHER', 'thor-storefront': 'THOR_STOREFRONT' });
export const RATE_DEFAULTS = Object.freeze({ perIpPerMin: 30, perAppPerMin: 120 });
// Per-connector defaults where the shared default is too small. Chat sends all its weather calls from one egress IP and
// as one app, so these are sized for chat's whole traffic (a product value: adjust with WEATHER_RATE_PER_*_PER_MIN).
export const RATE_DEFAULTS_BY_CONNECTOR = Object.freeze({ weather: Object.freeze({ perIpPerMin: 300, perAppPerMin: 600 }) });
// The most messages one /mcp JSON-RPC batch may carry. A longer batch is refused 400 before any message runs.
export const MCP_BATCH_MAX = 50;
// One limiter per isolate. The counts are not shared between isolates, and not stored anywhere else.
const limiter = createLimiter();

export const wrap = (source, data) => ({ untrusted: true, source, data });

// Stable JSON (sorted keys) so the args hash is the same however the caller ordered them.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort((a, b) => a.localeCompare(b))
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encodeUtf8(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The args keys that can carry a GraphQL document or its operation name. Plain search text (search, collection, ...) cannot
// change the operation: the adapters quote it (JSON.stringify in thorVariables), so it is not scanned.
const DOCUMENT_KEYS = new Set(['query', 'document', 'operation', 'operationName']);

// True when a document-carrying field inside args (at any depth) contains the words mutation or subscription (read actions only).
function mentionsMutation(value, underDocumentKey = false) {
  if (typeof value === 'string') return underDocumentKey && MUTATION.test(value);
  if (Array.isArray(value)) return value.some((v) => mentionsMutation(v, underDocumentKey));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => mentionsMutation(v, underDocumentKey || DOCUMENT_KEYS.has(k)));
  }
  return false;
}

// A read whose caller can send a GraphQL document: a capability that declares graphql: true (or a pinned input.operation),
// or an MCP tool, whose server may forward a query to a GraphQL backend. An adapter read without either takes plain text
// (Notion search, for one): its args are not scanned, so a search for "subscription plan" runs. The pinned GET (http) is never scanned.
function canCarryDocument(cap, transport) {
  if (cap.graphql === true || (cap.input && typeof cap.input.operation === 'string')) return true;
  return transport === 'mcp';
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Limits on a call's args, checked before anything walks them (mentionsMutation and canonicalJson recurse). Deeper or larger
// args are the caller's mistake: a 400 args answer.
export const ARGS_MAX_DEPTH = 16;
export const ARGS_MAX_BYTES = 64 * 1024;

// True when some container in value is nested deeper than max levels (the args object itself is level 1). Iterative, and it
// stops at the first container past the limit.
export function argsTooDeep(value, max = ARGS_MAX_DEPTH) {
  const stack = [[value, 1]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop();
    if (v === null || typeof v !== 'object') continue;
    if (depth > max) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v)) {
      if (child !== null && typeof child === 'object') stack.push([child, depth + 1]);
    }
  }
  return false;
}

// The byte cap on one call's args for this connector action. An adapter may raise it for an action that carries more
// content (its MAX_ARGS_BYTES map, action -> bytes); otherwise it is ARGS_MAX_BYTES. The adapter still enforces its own content limit.
export function argsByteCap(connector, action) {
  const adapter = adapterOf(connector);
  const caps = adapter && adapter.MAX_ARGS_BYTES;
  if (caps && typeof caps === 'object' && Object.hasOwn(caps, action)) {
    const cap = caps[action];
    if (Number.isSafeInteger(cap) && cap > ARGS_MAX_BYTES) return cap;
  }
  return ARGS_MAX_BYTES;
}

// True when the args serialize to more than cap bytes. Runs only after argsTooDeep, so the serialization (which recurses) only
// ever sees args within the depth limit.
export function argsOverBytes(value, cap = ARGS_MAX_BYTES) {
  return encodeUtf8(JSON.stringify(value)).byteLength > cap;
}

// The adapter registered for a connector name, or null. Only own keys count.
export function adapterOf(name) {
  if (!Object.hasOwn(ADAPTERS, name)) return null;
  const mod = ADAPTERS[name];
  return mod && typeof mod.call === 'function' ? mod : null;
}

// The absolute catalog URL of a generic GET capability, or null.
export function httpUrlOf(cap) {
  const m = HTTP_GET.exec(typeof cap.http === 'string' ? cap.http : '');
  return m ? m[1] : null;
}

// Which path runs an action: adapter, mcp, http, or null (501).
export function transportOf(desc, cap) {
  if (adapterOf(desc.name)) return 'adapter';
  if (desc.kind === 'oauth' && cap.mcpTool) return 'mcp';
  if (desc.kind === 'none' && cap.access === 'read' && httpUrlOf(cap)) return 'http';
  return null;
}

// Kinds whose adapter or MCP call carries the user's own token from the vault.
const usesUserToken = (desc) => desc.kind === 'oauth' || desc.kind === 'user-key';

// The platform keys an adapter may see: only the names the connector lists in platformEnv. A name may also be a
// service binding (an object with fetch, e.g. MAPS for flisk-maps, ADR 0107); those are passed as they are.
// FS1_KEY stands for every FS1_KEY_<time>: the key that signs calls to other Flisk services has the time it was made in its name.
export function platformEnvOf(desc, env) {
  const out = {};
  const names = Array.isArray(desc.platformEnv) ? desc.platformEnv : [];
  const keys = names.includes('FS1_KEY') ? Object.keys(env || {}).filter((n) => /^FS1_KEY_\d{12}$/.test(n)) : [];
  for (const name of [...names, ...keys]) {
    if (typeof name !== 'string' || !env) continue;
    const v = env[name];
    if (typeof v === 'string' || (v && typeof v.fetch === 'function')) out[name] = v;
  }
  return out;
}

// The user's token for kind oauth (refreshed when due) or user-key (the stored key), with the refresh_version it was
// read at (null for user-key). Throws ConnectionError.
async function userToken(ctx, desc, login, opts = {}) {
  if (desc.kind === 'oauth') return readToken(ctx, desc, login, opts);
  const loaded = await loadGrant(ctx.db, ctx.env, login, desc.name, ctx.githubId, ctx.app);
  if (!loaded || !loaded.grant) throw new ConnectionError('not_connected');
  if (loaded.row.status === 'needs_reconnect') throw new ConnectionError('needs_reconnect');
  return { access: loaded.grant.access, version: null };
}

// The refusal a call would get now for want of a connection, or null when it can run. Same checks as userToken, but it
// never refreshes a token: a write or spend asks for approval only when the approved run can get past this point.
async function connectionRefusal(ctx, desc, cap, login) {
  if (!usesUserToken(desc) || cap.needsToken === false) return null;
  const loaded = await loadGrant(ctx.db, ctx.env, login, desc.name, ctx.githubId, ctx.app);
  if (!loaded || !loaded.grant) return 'not_connected';
  if (loaded.row.status === 'needs_reconnect') return 'needs_reconnect';
  return null;
}

// Runs an upstream MCP read with the connector's token, refreshing once when upstream answers 401.
async function readUpstream(ctx, desc, cap, login, args) {
  let held = await userToken(ctx, desc, login);
  let out = await runTool(desc, ctx.deps.fetch, held.access, cap.mcpTool, args);
  if (out.status === 401) {
    held = await userToken(ctx, desc, login, { rejected: held });
    out = await runTool(desc, ctx.deps.fetch, held.access, cap.mcpTool, args);
  }
  if (out.status === 401) {
    await markNeedsReconnect(ctx.db, login, desc.name, 'upstream rejected the token', ctx.deps.now(), held.version);
    throw new ConnectionError('needs_reconnect');
  }
  return out;
}

// Runs the adapter's checkWrite (when it has one) with the token the call would use. Resolves to null when the write can go ahead, to {preview}
// when the adapter also made what the person reads before a yes (github save_change, ADR 0161), or to the response to send now: 400 for args
// Linear would refuse, 409 when the token is refused (the connection then needs a reconnect).
async function checkWriteOf(ctx, desc, cap, login, input, { refused = null } = {}) {
  const adapter = adapterOf(desc.name);
  if (!adapter || typeof adapter.checkWrite !== 'function') return null;
  const needsToken = usesUserToken(desc) && cap.needsToken !== false;
  let held = null;
  try {
    held = needsToken ? await userToken(ctx, desc, login, refused ? { rejected: refused } : {}) : null;
  } catch (err) {
    // A connection with no usable token (e.g. a refused grant with no refresh token) answers 409 here, the same as the call would.
    // The token endpoint's timeout is the 504 runAdapter gives. Anything else is a real failure and is not swallowed.
    if (err instanceof ConnectionError) return refusedBody(err.reason);
    if (err && err.status === 504) return { status: 504, body: { error: 'upstream', message: 'upstream timeout' } };
    throw err;
  }
  const token = held ? held.access : null;
  try {
    const checked = await adapter.checkWrite({ action: cap.id, args: input, env: platformEnvOf(desc, ctx.env), fetch: ctx.deps.fetch, token, login, githubId: ctx.githubId, connector: desc.name });
    return checked?.preview ? { preview: checked.preview } : null;
  } catch (err) {
    const status = err && typeof err.status === 'number' ? err.status : 0;
    const message = String((err && err.message) || '').slice(0, 200);
    if (status === 401 && token !== null) {
      if (!refused && desc.kind === 'oauth') return checkWriteOf(ctx, desc, cap, login, input, { refused: held });
      await markNeedsReconnect(ctx.db, login, desc.name, 'upstream rejected the token', ctx.deps.now(), held.version);
      return refusedBody('needs_reconnect');
    }
    if (status === 400) return { status: 400, body: { error: 'args', message } };
    if (status === 503) return { status: 503, body: { error: 'unavailable', message } };
    if (status === 504) return { status: 504, body: { error: 'timeout', message } };
    if (Object.hasOwn(PASSED_ON, status)) return passedOn(err, status);
    return { status: 502, body: { error: 'upstream', message: message || 'adapter failed' } };
  }
}

// Answers of an upstream that are the person's to act on, not an outage: they keep their status and message.
const PASSED_ON = { 403: 'upstream', 404: 'not_found', 409: 'conflict', 429: 'upstream' };
function passedOn(err, status) {
  const headers = status === 429 && typeof err.retryAfter === 'string' && err.retryAfter ? { 'retry-after': err.retryAfter } : undefined;
  return { status, body: { error: PASSED_ON[status], message: String(err.message).slice(0, 200) }, ...(headers ? { headers } : {}) };
}

// An adapter call. The adapter may throw an Error with status 400 (bad input), 401 (token refused), 501 (not wired)
// or 503 (connector not enabled yet, e.g. a GDRIVE_ENABLED gate) or 504 (upstream timed out). Those pass through; any other status is a 502 upstream.
// A refused token is refreshed once (oauth), then the connection needs a reconnect.
// A capability with needsToken: false makes no call upstream (e.g. google-drive open_drive), so it runs with no token and needs no connection.
// refused: the token of the attempt upstream rejected (oauth retries once, with a token read behind that one).
async function runAdapter(ctx, desc, cap, login, input, { refused = null } = {}) {
  const adapter = adapterOf(desc.name);
  // A connector that is not enabled yet (its adapter's gate) answers 503 before any connection is checked or token refreshed:
  // the person must not be told to connect a connector that cannot be connected.
  const disabled = adapterDisabledReason(desc.name, ctx.env);
  if (disabled) return { status: 503, body: { error: 'unavailable', message: disabled } };
  const needsToken = usesUserToken(desc) && cap.needsToken !== false;
  let held = null;
  try {
    held = needsToken ? await userToken(ctx, desc, login, refused ? { rejected: refused } : {}) : null;
  } catch (err) {
    // The token endpoint did not answer in time (a 504 from oauth): the call is a timeout, and the grant is left as it was.
    if (err && err.status === 504) return { status: 504, body: { error: 'upstream', message: 'upstream timeout' } };
    throw err;
  }
  const token = held ? held.access : null;
  try {
    const data = await adapter.call({
      action: cap.id,
      capability: cap,
      args: input,
      env: platformEnvOf(desc, ctx.env),
      fetch: ctx.deps.fetch,
      // The D1 binding, for adapters that keep their own rows (fleet-computers writes the fleet_pods ledger, ADR 0110).
      db: ctx.db,
      token,
      login,
      githubId: ctx.githubId,
      app: ctx.app,
      connector: desc.name,
    });
    return { status: 200, body: { result: wrap(desc.name, data === undefined ? null : data) } };
  } catch (err) {
    const status = err && typeof err.status === 'number' ? err.status : 0;
    if (status === 401 && held !== null) {
      if (!refused && desc.kind === 'oauth') return runAdapter(ctx, desc, cap, login, input, { refused: held });
      await markNeedsReconnect(ctx.db, login, desc.name, 'upstream rejected the token', ctx.deps.now(), held.version);
      throw new ConnectionError('needs_reconnect');
    }
    if (status === 400) return { status: 400, body: { error: 'args', message: String(err.message || '').slice(0, 200) } };
    if (status === 501) return { status: 501, body: { error: 'not_wired', message: String(err.message).slice(0, 200) } };
    if (status === 503) return { status: 503, body: { error: 'unavailable', message: String(err.message).slice(0, 200) } };
    // An adapter's upstream timeout is the documented 504 upstream timeout (README, time limits), the same body as the transports.
    if (status === 504) return { status: 504, body: { error: 'upstream', message: 'upstream timeout' } };
    // Not found, a rate limit (with its retry-after), a refusal, or a change that somebody else made first.
    if (Object.hasOwn(PASSED_ON, status)) return passedOn(err, status);
    return { status: 502, body: { error: 'upstream', message: String((err && err.message) || 'adapter failed').slice(0, 200) } };
  }
}

// A string holding an unpaired UTF-16 surrogate: encodeURIComponent throws on it, and it is the caller's bad input.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// Fills {param} placeholders of a catalog URL from args, URL-encoded. Missing: {missing: name}. Not valid text: {invalid: name}.
export function fillUrl(template, args) {
  let missing = null;
  let invalid = null;
  const url = template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key) => {
    const v = args[key];
    if (v === undefined || v === null || typeof v === 'object' || String(v) === '') {
      missing = missing || key;
      return '';
    }
    if (LONE_SURROGATE.test(String(v))) {
      invalid = invalid || key;
      return '';
    }
    return encodeURIComponent(String(v));
  });
  if (missing) return { missing };
  if (invalid) return { invalid };
  return { url };
}

// A catalog capability may list the values a parameter takes in "enums" ({param: [values]}). A value outside its list is the
// caller's mistake, so it is a 400 args error before any fetch. Returns the message, or null when every listed value is allowed.
export function enumError(cap, input) {
  if (!isPlainObject(cap.enums)) return null;
  for (const [key, values] of Object.entries(cap.enums)) {
    const v = input[key];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(values) || typeof v !== 'string' || !values.includes(v)) return `${key} must be one of ${values.join(', ')}`;
  }
  return null;
}

// The generic GET transport: kind none, a read, the catalog's own URL. Redirects are refused.
// A capability may declare "defaults": {param: value} for its placeholders. A parameter the caller leaves out (or sends
// empty) takes its default; a value the caller sends always wins.
export function withDefaults(cap, input) {
  const defaults = cap.defaults && typeof cap.defaults === 'object' ? cap.defaults : {};
  const out = { ...defaults };
  for (const [key, v] of Object.entries(input || {})) {
    if (v !== undefined && v !== null && String(v) !== '') out[key] = v;
  }
  return out;
}

// Upstream statuses that are the caller's own input error, passed to the caller unchanged by the generic GET transport.
const PASS_THROUGH_STATUS = new Set([400, 404, 422]);

// Connectors whose origin is a sibling Worker on the same zone. A Worker cannot fetch such a Worker by its public address
// (Cloudflare 1033, ADR 0111 step 5, ADR 0112), so the platform gives it a service binding and the request goes through that.
const HTTP_BINDINGS = { citable: 'CITABLE', ranker: 'RANKER', 'link-preview': 'LINK_PREVIEW' };

// The fetch for the generic GET transport: the connector's service binding when the platform gives one, else the gateway's fetch.
function httpFetchOf(ctx, desc) {
  const name = Object.hasOwn(HTTP_BINDINGS, desc.name) ? HTTP_BINDINGS[desc.name] : null;
  const binding = name && ctx.env ? ctx.env[name] : null;
  if (binding && typeof binding.fetch === 'function') return (url, init) => binding.fetch(url, init);
  return ctx.deps.fetch;
}

async function runHttp(ctx, desc, cap, input) {
  const template = httpUrlOf(cap);
  const merged = withDefaults(cap, input);
  const filled = fillUrl(template, merged);
  if (filled.missing) return { status: 400, body: { error: 'args', message: `missing ${filled.missing}` } };
  if (filled.invalid) return { status: 400, body: { error: 'args', message: `${filled.invalid} is not valid text` } };
  if (filled.url.length > HTTP_URL_LIMIT) return { status: 400, body: { error: 'args', message: `url is longer than ${HTTP_URL_LIMIT} characters` } };
  const bad = enumError(cap, merged);
  if (bad) return { status: 400, body: { error: 'args', message: bad } };
  const signal = AbortSignal.timeout(HTTP_TIMEOUT_MS);
  const timedOut = { status: 504, body: { error: 'upstream', message: 'upstream timeout' } };
  let r;
  try {
    r = await withDeadline(
      signal,
      httpFetchOf(ctx, desc)(filled.url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal,
      }),
    );
  } catch (e) {
    if (signal.aborted) return timedOut;
    return { status: 502, body: { error: 'upstream', message: 'upstream unreachable' } };
  }
  if (!r.ok) {
    // A 400, 404 or 422 means the caller's input was refused upstream, and a 429 is a rate limit: both pass through so the caller
    // can act on them. Any other upstream failure (5xx, 401, 403, ...) is an upstream problem and stays a 502.
    const message = `upstream HTTP ${r.status}`;
    if (r.status === 429) {
      const retryAfter = r.headers && r.headers.get ? r.headers.get('retry-after') : null;
      const headers = retryAfter ? { 'retry-after': retryAfter } : undefined;
      return { status: 429, body: { error: 'upstream', message }, headers };
    }
    // A 400 or 422 is the caller's own bad input, so it is labelled args (as the gateway labels its own refusals), with the upstream message.
    if (r.status === 400 || r.status === 422) return { status: r.status, body: { error: 'args', message } };
    if (PASS_THROUGH_STATUS.has(r.status)) return { status: r.status, body: { error: 'upstream', message } };
    return { status: 502, body: { error: 'upstream', message } };
  }
  let text;
  try {
    text = await withDeadline(signal, readCappedText(r, HTTP_RESULT_LIMIT));
  } catch {
    // The body stream stalled past the deadline: a 504. Any other mid-read failure (a reset) is an upstream problem, a 502. Never a thrown error.
    if (signal.aborted) return timedOut;
    return { status: 502, body: { error: 'upstream', message: 'upstream body unreadable' } };
  }
  // A body over the cap is an upstream problem for the caller to see, not a truncated answer: only a complete body that is not
  // JSON is returned as {text}.
  if (text === null) return { status: 502, body: { error: 'upstream', message: 'upstream body too large' } };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { text };
  }
  return { status: 200, body: { result: wrap(desc.name, data) } };
}

// True when the connector's adapter marks the action internal-only (INTERNAL_ONLY): the gateway never runs or parks it.
export function internalOnly(connector, action) {
  const adapter = adapterOf(connector);
  return !!adapter && adapter.INTERNAL_ONLY instanceof Set && adapter.INTERNAL_ONLY.has(action);
}

// Runs one action now through its transport. Returns {status, body}; may throw ConnectionError.
async function execute(ctx, desc, cap, login, input) {
  const transport = transportOf(desc, cap);
  if (transport === 'adapter') return runAdapter(ctx, desc, cap, login, input);
  if (transport === 'http') return runHttp(ctx, desc, cap, input);
  if (transport === 'mcp') {
    let out;
    try {
      out = await readUpstream(ctx, desc, cap, login, input);
    } catch (err) {
      // The token endpoint did not answer in time: a timeout, not a connection problem.
      if (err && err.status === 504) return { status: 504, body: { error: 'upstream', message: 'upstream timeout' } };
      throw err;
    }
    if (out.status === 504) return { status: 504, body: { error: 'upstream', message: 'upstream timeout' } };
    if (out.error) return { status: 502, body: { error: 'upstream', message: out.error } };
    const failure = toolFailure(out.result);
    // The tool's own failure text is provider-controlled: the caller gets a fixed message, never the text.
    if (failure !== null) return { status: 502, body: { error: 'upstream', message: 'upstream tool reported an error' } };
    return { status: 200, body: { result: wrap(desc.name, out.result) } };
  }
  return { status: 501, body: { error: 'not wired yet' } };
}

const refusedBody = (reason) => ({ status: 409, body: { error: reason } });

// A guest may run only a read of a kind none connector (no sign-in, no vault, no platform key), or a read the catalog marks
// public: true (a platform read with no account needed, e.g. fleet-computers providers, the public price list). validate.mjs keeps
// public to platform reads.
const guestMayRun = (desc, cap) => cap.access === 'read' && (desc.kind === 'none' || cap.public === true);

// A readable line for the person who approves a write or spend: the capability's summary template with {name} filled from the args.
// Args are the caller's own text, so each value is cut short; a missing value shows as "?". Null when the capability has no template.
// Cuts are by code point (Array.from), never by UTF-16 unit, so an emoji on the cut is not left as a lone surrogate.
// Controls (C0, DEL, C1), bidi overrides and isolates, line separators and zero-width characters (HIDDEN_CHARS): shown as spaces in an approval line.
// Line breaks (LF, CR, CRLF, VT, FF, NEL, U+2028, U+2029) are shown as a visible marker (⏎), not a space, so a
// multi-line arg still reads as several lines to the approver.
const LINE_BREAKS = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;
const LINE_BREAK_MARK = '\u23ce';
// One approval-line text: line breaks become the marker first (before the controls become spaces), then the rest.
function visibleLine(text) {
  return text.replace(LINE_BREAKS, LINE_BREAK_MARK).replace(HIDDEN_CHARS, ' ');
}

export function summaryOf(cap, input) {
  if (typeof cap.summary !== 'string' || !cap.summary) return null;
  const line = cap.summary.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key) => {
    const v = input[key];
    // Control characters become spaces, so an arg cannot break the approval line in two.
    return v === undefined || v === null || typeof v === 'object'
      ? '?'
      : Array.from(visibleLine(String(v))).slice(0, 80).join('');
  });
  return Array.from(line).slice(0, 300).join('');
}

// A 429 when a RATE_LIMITED connector's call is over its per-IP or per-app limit for this minute; null otherwise.
// Checks the client IP (ctx.ip, from cf-connecting-ip) first, then the app (or the login when no app is named).
function rateLimitFor(ctx, claims, connector) {
  if (!Object.hasOwn(RATE_LIMITED, connector)) return null;
  const prefix = RATE_LIMITED[connector];
  const env = ctx.env || {};
  const defaults = Object.hasOwn(RATE_DEFAULTS_BY_CONNECTOR, connector) ? RATE_DEFAULTS_BY_CONNECTOR[connector] : RATE_DEFAULTS;
  const perIp = parseLimit(env[`${prefix}_RATE_PER_IP_PER_MIN`], defaults.perIpPerMin);
  const perApp = parseLimit(env[`${prefix}_RATE_PER_APP_PER_MIN`], defaults.perAppPerMin);
  const lim = (ctx.deps && ctx.deps.rateLimiter) || limiter;
  const over = (v) => ({ status: 429, body: { error: 'rate limited' }, headers: { 'retry-after': String(v.retryAfterSeconds) } });
  const byIp = lim.check(`ip:${ctx.ip || 'unknown'}:${connector}`, perIp);
  if (!byIp.ok) return over(byIp);
  // An outside agent is its own connection, not one app shared by every agent.
  const byApp = lim.check(`app:${claims.agent || claims.app || claims.login || 'unknown'}:${connector}`, perApp);
  if (!byApp.ok) return over(byApp);
  return null;
}

// An outside agent asked for a connector its person did not tick (ADR 0128). The agent cannot change that, so it gets a link for the
// person (ADR 0165). The link gives no right: the page asks them. One that is switched off is not offered, so nobody is sent there for it.
const addLink = (claims, connector) => `https://account.flisk.si/agents/add?${new URLSearchParams({ agent: claims.agent, connector })}`;
const notTicked = (desc, env, claims) => {
  const title = desc.title || desc.name;
  if (!connectorEnabled(desc, env) || !platformConfigured(desc, env)) return { status: 403, body: { error: 'not_ticked', message: `${title} is not available in Flisk now, and the person cannot turn it on` } };
  const allow_at = addLink(claims, desc.name);
  return { status: 403, body: { error: 'not_ticked', message: `the person has not allowed this agent to use ${title}. If they want that, give them this link: ${allow_at} . It asks them, and ${title} works here as soon as they press Allow. No new conversation is needed`, allow_at } };
};

// The one path for every action, used by /api/call and by the MCP "call" tool.
// claims: {login, app, scopes, githubId?}. Returns {status, body}.
export async function runCall(ctx, claims, connector, action, args) {
  ctx = { ...ctx, githubId: claims.githubId, app: claims.app };
  const { catalog, db, env, deps } = ctx;
  const desc = catalog.get(connector);
  if (!desc) return { status: 404, body: { error: 'unknown_connector' } };
  const cap = catalog.capability(connector, action);
  if (!cap) return { status: 404, body: { error: 'unknown_action' } };
  if (claims.anon && !guestMayRun(desc, cap)) return { status: 403, body: SIGN_IN };
  // An outside agent gets only the connectors its person ticked (ADR 0128).
  if (claims.agent && !claims.connectors.includes(connector)) return notTicked(desc, ctx.env, claims);
  // Other people's data needs its own tick (ADR 0134).
  // An action whose approval needs more than one line to read is only for our own apps, which show it (ADR 0161).
  if (claims.agent && cap.agents === false) return { status: 403, body: { error: 'not_for_agents', message: 'this action is only available inside Flisk' } };
  if (claims.agent && cap.othersData === true && !claims.connectors.includes(`${connector}:others`)) return { status: 403, body: { error: 'not_ticked', message: `the person has not allowed this agent to see this data. If they want that, give them this link, where it has a box of its own: ${addLink(claims, connector)}`, allow_at: addLink(claims, connector) } };
  const openRead = isListedApp(deps, claims.app) && guestMayRun(desc, cap);
  if (!openRead && !mayCall(deps, claims.app, connector)) return { status: 403, body: { error: 'app_not_allowed' } };
  if (cap.returnsSecret === true) return { status: 403, body: { error: 'secret_action' } };

  const scope = ACCESS_SCOPES[cap.access];
  if (!scope) return { status: 403, body: { error: 'access' } };
  if (!claims.scopes.includes(scope)) return { status: 403, body: { error: 'scope' } };

  const input = args === undefined || args === null ? {} : args;
  if (!isPlainObject(input)) return { status: 400, body: { error: 'args' } };
  if (argsTooDeep(input)) return { status: 400, body: { error: 'args', message: `args nested deeper than ${ARGS_MAX_DEPTH} levels` } };
  const argsCap = argsByteCap(desc.name, cap.id);
  if (argsOverBytes(input, argsCap)) return { status: 400, body: { error: 'args', message: `args larger than ${argsCap / 1024} KB (the limit for ${action})` } };

  vaultKey(env); // a missing VAULT_KEY is 503 for every call, never an empty key
  // Neither an adapter nor an mcpTool (nor a generic GET): the action is not wired yet.
  const transport = transportOf(desc, cap);
  if (!transport) return { status: 501, body: { error: 'not wired yet' } };
  // Internal-only actions (e.g. the App's own writes) never run or park for a caller: nothing a requester approves can check them.
  if (internalOnly(connector, action)) return { status: 403, body: { error: 'internal_only' } };

  const limited = rateLimitFor(ctx, claims, connector);
  if (limited) return limited;

  if (cap.access === 'read') {
    if (canCarryDocument(cap, transport) && mentionsMutation(input)) return { status: 400, body: { error: 'mutation_refused' } };
    try {
      return await execute(ctx, desc, cap, claims.login, input);
    } catch (err) {
      if (err instanceof ConnectionError) return refusedBody(err.reason);
      throw err;
    }
  }

  // write / spend: a pending row; a person approves it once. The adapter's summary (what the person is approving) is stored with it.
  let summary;
  try {
    summary = adapterSummaryOf(connector, action, input) ?? summaryOf(cap, input);
  } catch (err) {
    if (err && err.status === 400) return { status: 400, body: { error: 'args', message: String(err.message || '').slice(0, 200) } };
    throw err;
  }
  // Refused up front, the same as a read: nobody is asked to approve a call that cannot run (it would burn the pending row).
  // A connector that is not enabled yet (its adapter's gate, e.g. NOTION_ENABLED) answers 503 now, before anything is parked.
  const disabled = adapterDisabledReason(connector, ctx.env);
  if (disabled) return { status: 503, body: { error: 'unavailable', message: disabled } };
  const refused = await connectionRefusal(ctx, desc, cap, claims.login);
  if (refused) return refusedBody(refused);
  // An adapter that can tell now that the write would fail (checkWrite) is asked before the row is parked: a refusal is answered here.
  const checked = await checkWriteOf(ctx, desc, cap, claims.login, input);
  if (checked && !checked.preview) return checked;
  // The adapter's normalized args are what is stored, hashed and later run, so the approval matches the call.
  const stored = normalizedArgsOf(connector, action, input);
  const id = bytesToB64url(crypto.getRandomValues(new Uint8Array(18)));
  const argsJson = canonicalJson(stored);
  const argsHash = await sha256Hex(argsJson);
  await insertPending(db, [id, claims.login, claims.app, connector, action, argsJson, argsHash, deps.now()], summary, claims.githubId ?? null);
  const body = { pending: { id, connector, action, args: stored, summary, ...(checked ? { preview: checked.preview } : {}) } };
  // An outside agent tells its person where to approve. Nothing runs until they do, and it expires after 10 minutes.
  if (claims.agent) {
    body.approve_at = 'https://account.flisk.si/waiting';
    body.next = 'Nothing has run yet. Give the person the approve_at link: they have 10 minutes to approve it there. You get no message when they do: ask request_status with the pending id. If it expired, ask for the change again. If they refused it, do not ask again unless they tell you to.';
  }
  return { status: 202, body };
}

// migrations/0002_pending_summary.sql adds pending.summary, and nothing runs it on deploy. A worker deployed before that migration
// is applied must still take writes and spends, so a missing summary column stores the row without the approval line.
const NO_SUMMARY_COLUMN = /has no column named summary|no such column:? summary/i;
async function insertPending(db, [id, login, app, connector, action, argsJson, argsHash, created], summary, githubId) {
  try {
    await db
      .prepare(
        'INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created, status, summary, github_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(id, login, app, connector, action, argsJson, argsHash, created, 'waiting', summary, githubId)
      .run();
  } catch (err) {
    if (!NO_SUMMARY_COLUMN.test(String((err && err.message) || ''))) throw err;
    await db
      .prepare('INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created, status, github_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, login, app, connector, action, argsJson, argsHash, created, 'waiting', githubId)
      .run();
  }
  await wroteRow(db, login, githubId);
}

// The reason an adapter's connector is not enabled (its env gate is closed), or null. The adapter decides; the gateway only asks.
function adapterDisabledReason(connector, env) {
  const adapter = adapterOf(connector);
  if (!adapter || typeof adapter.disabledReason !== 'function') return null;
  return adapter.disabledReason(env) ?? null;
}

// The adapter's approval line for a write or spend, or null (then the catalog's summary template is used). It may throw a 400 for bad args (see approvalSummary in the adapter).
function adapterSummaryOf(connector, action, input) {
  const adapter = adapterOf(connector);
  if (!adapter || typeof adapter.approvalSummary !== 'function') return null;
  const line = adapter.approvalSummary(action, input);
  if (typeof line !== 'string' || !line) return null;
  // Unsafe characters (controls, bidi overrides, zero-width) become spaces first, then the line is cut by code points so an emoji
  // straddling the 500-character line is not split into a lone surrogate.
  return Array.from(visibleLine(line)).slice(0, 500).join('');
}

// The adapter's normalized args for a write, or the args unchanged when the adapter has no normalizeArgs.
function normalizedArgsOf(connector, action, input) {
  const adapter = adapterOf(connector);
  if (!adapter || typeof adapter.normalizeArgs !== 'function') return input;
  return adapter.normalizeArgs(action, input) ?? input;
}

const MAY_HAVE_HAPPENED = 'it may have happened, so check before you ask again';
// A call that is still 'running' this long after it was asked for has died: 10 minutes to approve it, and more than any call takes.
const RUNNING_MAX_SECONDS = PENDING_TTL_SECONDS + 300;

// Marks a change as failed, with the line the person sees on the page where they approved it, for the agent that asked (ADR 0154).
// One write, so nobody reads 'failed' without its reason. After a timeout or an error of the service (502, 504) it says that the change may have happened.
async function failPending(db, id, { status, body }) {
  const line = visibleLine(String(body.message || body.error));
  const reason = Array.from(status === 502 || status === 504 ? `${line}: ${MAY_HAVE_HAPPENED}` : line).slice(0, 300).join('');
  await db.prepare("UPDATE pending SET status = 'failed', error = ? WHERE id = ?").bind(reason, id).run();
}

/**
 * GET /agent/pending/<id> and the MCP tool request_status (ADR 0155): what happened to a change that this person's agent asked for (ADR 0154): waiting, running, done, failed
 * with the reason, refused by the person (ADR 0156), or expired. Never the answer of the call.
 */
export async function pendingOutcome(ctx, claims, id) {
  const row = await ctx.db
    .prepare("SELECT connector, status, error, created FROM pending WHERE id = ? AND login = ? AND github_id = ? AND app = 'agent'")
    .bind(id, claims.login, claims.githubId).first();
  // The same answer for a change that is not there and one of a connector this connection may not use.
  if (!row || !claims.connectors.includes(row.connector)) return { status: 404, body: { error: 'not_found' } };
  const age = ctx.deps.now() - row.created;
  if (row.status === 'waiting' && age > PENDING_TTL_SECONDS) return { status: 200, body: { status: 'expired' } };
  if (row.status === 'running' && age > RUNNING_MAX_SECONDS) return { status: 200, body: { status: 'failed', reason: `it did not finish: ${MAY_HAVE_HAPPENED}` } };
  return { status: 200, body: { status: row.status, ...(row.status === 'failed' ? { reason: row.error } : {}) } };
}

// The row this app and person may answer, for approve and refuse alike: {row}, or {answer} with a 404 when it is not theirs.
async function answerableRow({ db }, claims, id) {
  // A row belongs to the app that parked it: another app's approve token (same login) finds nothing.
  // The account page may also approve what an outside agent waits with (ADR 0128).
  const owner = claims.app === 'account' ? 'agent' : claims.app;
  const row = await db.prepare('SELECT * FROM pending WHERE id = ? AND login = ? AND app IN (?, ?)').bind(id, claims.login, claims.app, owner).first();
  return row ? { row } : { answer: { status: 404, body: { error: 'not_found' } } };
}

// Takes a row out of 'waiting'. True for one caller only, so a change is approved once or refused, never both.
async function leaveWaiting(db, row, status) {
  const done = await db.prepare("UPDATE pending SET status = ? WHERE id = ? AND login = ? AND app = ? AND status = 'waiting'").bind(status, row.id, row.login, row.app).run();
  return (done && done.meta ? done.meta.changes : (done && done.changes) || 0) === 1;
}

/**
 * POST /api/pending/<id>/refuse: the person says no (ADR 0156). Nothing runs, and the change can never be approved afterwards.
 * Refusing again answers the same. Expired (>10 min), or approved already: 410.
 */
export async function refusePending(ctx, claims, id) {
  const { row, answer } = await answerableRow(ctx, claims, id);
  if (answer) return answer;
  if (row.status === 'waiting' && ctx.deps.now() - row.created <= PENDING_TTL_SECONDS) {
    if ((await leaveWaiting(ctx.db, row, 'refused')) && carriesFiles(row)) await forgetFiles(ctx.db, id);
  }
  // Read again: the other half of a double click may have refused it first.
  const { status } = (await ctx.db.prepare('SELECT status FROM pending WHERE id = ?').bind(id).first()) ?? {};
  return status === 'refused' ? { status: 200, body: { refused: true } } : { status: 410, body: { error: 'expired_or_used' } };
}

// POST /api/pending/<id>/approve: runs the stored call once. Expired (>10 min), used or refused: 410.
export async function approvePending(ctx, claims, id) {
  const { db, catalog, deps } = ctx;
  const { row, answer } = await answerableRow(ctx, claims, id);
  if (answer) return answer;
  const now = deps.now();
  if (row.status !== 'waiting' || now - row.created > PENDING_TTL_SECONDS) {
    if (row.status === 'waiting') {
      await db.prepare("UPDATE pending SET status = 'expired' WHERE id = ? AND status = 'waiting'").bind(id).run();
      if (carriesFiles(row)) await forgetFiles(db, id);
    }
    return { status: 410, body: { error: 'expired_or_used' } };
  }
  // Single use: only the caller that flips waiting -> running runs the call.
  if (!(await leaveWaiting(db, row, 'running'))) return { status: 410, body: { error: 'expired_or_used' } };
  // The call has its own copy now. What stays is the summary (ADR 0161).
  if (carriesFiles(row)) await forgetFiles(db, id);
  const refuse = async (answer) => {
    await failPending(db, id, answer);
    return answer;
  };
  // A row parked before an action became internal-only is refused here, and never reaches the adapter.
  if (internalOnly(row.connector, row.action)) {
    return refuse({ status: 403, body: { error: 'internal_only' } });
  }

  if ((await sha256Hex(row.args_json)) !== row.args_hash) {
    return refuse({ status: 409, body: { error: 'args_hash' } });
  }
  // A row parked before the app lost this connector is refused too.
  if (!mayCall(deps, row.app, row.connector)) {
    return refuse({ status: 403, body: { error: 'app_not_allowed' } });
  }
  const desc = catalog.get(row.connector);
  const cap = catalog.capability(row.connector, row.action);
  if (!desc || !cap || !transportOf(desc, cap)) {
    return refuse({ status: 501, body: { error: 'not wired yet' } });
  }
  try {
    // The call runs for the person and the app that parked it: a grant of another GitHub id, or closed to that app since, is not used.
    const out = await execute({ ...ctx, githubId: row.github_id, app: row.app }, desc, cap, row.login, JSON.parse(row.args_json));
    if (out.status !== 200) return refuse(out);
    await db.prepare("UPDATE pending SET status = 'done' WHERE id = ?").bind(id).run();
    return out;
  } catch (err) {
    if (err instanceof ConnectionError) return refuse(refusedBody(err.reason));
    await failPending(db, id, { status: 504, body: { error: 'internal' } });
    throw err;
  }
}

// ---- MCP endpoint: exactly five tools ----

export const MCP_TOOLS = [
  {
    name: 'list_connections',
    title: "List Connectors",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Lists every connector with its kind, title, status and number of actions for this user. An outside agent sees only the ones its person ticked: another one, such as ship (puts an app online), has to be ticked first, and describe says how.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'describe',
    title: "Describe Connector",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Describes one connector: its actions with their access level and inputs. Secret actions are not listed.',
    inputSchema: {
      type: 'object',
      properties: { connector: { type: 'string' } },
      required: ['connector'],
      additionalProperties: false,
    },
  },
  {
    // The same as call for an action that only reads, under a name an app can allow without allowing changes (ADR 0178).
    name: 'read',
    title: 'Read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Runs one action of a connector that only reads (access read in describe) and answers now. It never changes or pays anything: use call for that.',
    inputSchema: {
      type: 'object',
      properties: {
        connector: { type: 'string' },
        action: { type: 'string' },
        args: { type: 'object' },
      },
      required: ['connector', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'call',
    title: "Call",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Runs one action of a connector. Read actions answer now; write and spend actions answer 202 with a pending id and run only after the person approved them.',
    inputSchema: {
      type: 'object',
      properties: {
        connector: { type: 'string' },
        action: { type: 'string' },
        args: { type: 'object' },
      },
      required: ['connector', 'action'],
      additionalProperties: false,
    },
  },
  {
    name: 'request_status',
    title: 'Check a Request',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: 'Says what happened to a write or spend action that an outside agent asked for with call: waiting (the person has not approved it yet), running, done, expired (not approved in 10 minutes), refused (the person said no, nothing ran: do not ask again unless they tell you to), or failed with the reason. It does not return the answer of the action and cannot approve it. Wait at least 10 seconds before asking again.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'the pending id that call answered with' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

// JSON-RPC 2.0 ids are a string, a number or null. Anything else (including an absent id) is answered with null.
const isValidRpcId = (id) => id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: isValidRpcId(id) ? id : null, error: { code, message } });

async function toolCall(ctx, claims, name, args) {
  const { catalog } = ctx;
  if (name === 'list_connections') {
    const all = await listConnections(ctx.db, claims.login, catalog, { anon: claims.anon, env: ctx.env, githubId: claims.githubId, app: claims.app });
    const about = (c) => ({ ...c, ...(typeof catalog.get(c.name).about === 'string' ? { about: catalog.get(c.name).about } : {}) });
    return { status: 200, body: { connections: (claims.agent ? all.filter((c) => claims.connectors.includes(c.name)) : all).map(about) } };
  }
  if (name === 'describe') {
    const desc = catalog.get(args.connector);
    if (!desc) return { status: 404, body: { error: 'unknown_connector' } };
    if (claims.agent && !claims.connectors.includes(args.connector)) return notTicked(desc, ctx.env, claims);
    if (claims.anon && desc.kind !== 'none') return { status: 403, body: SIGN_IN };
    return {
      status: 200,
      body: {
        name: desc.name,
        kind: desc.kind,
        title: desc.title || desc.service || desc.name,
        actions: publicCapabilities(desc)
          .filter((c) => c.returnsSecret !== true && !(claims.agent && c.agents === false))
          .map(({ id, title, does, access, input, useWhen, notFor }) => ({
            id,
            title,
            does,
            access,
            input: input || {},
            ...(useWhen ? { useWhen } : {}),
            ...(notFor ? { notFor } : {}),
          })),
      },
    };
  }
  if (name === 'request_status') {
    // Only outside agents have changes that somebody else approves (ADR 0155). An app of ours approves its own and gets the answer.
    if (!claims.agent) return { status: 403, body: { error: 'agents_only' } };
    return typeof args.id === 'string' ? pendingOutcome(ctx, claims, args.id) : { status: 400, body: { error: 'args', message: 'id must be the pending id that call answered with' } };
  }
  // read refuses an action that changes or pays before anything is parked or run. An unknown one gets the answer call gives.
  if (name === 'read') {
    const cap = catalog.capability(args.connector, args.action);
    if (cap && cap.access !== 'read') return { status: 400, body: { error: 'not_a_read', message: 'this action changes something or costs money: use call, and the person approves it' } };
  }
  return runCall(ctx, claims, args.connector, args.action, args.args);
}

async function oneMessage(ctx, claims, msg) {
  if (
    !isPlainObject(msg) ||
    msg.jsonrpc !== '2.0' ||
    typeof msg.method !== 'string' ||
    (msg.id !== undefined && !isValidRpcId(msg.id))
  ) {
    return rpcError(isPlainObject(msg) ? msg.id : null, -32600, 'invalid request');
  }
  if (msg.id === undefined) return null; // notification: no answer
  const { id, method, params } = msg;
  if (method === "server/discover") return {
      jsonrpc: '2.0',
      id,
      result: {
        resultType: "complete", supportedVersions: ["2026-07-28", "2025-06-18", "2025-03-26"],
        capabilities: { tools: {} },
        serverInfo: { name: 'flisk-connectors', version: '1' },
      },
    };
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'flisk-connectors', version: '1' },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  if (method === 'tools/call') {
    if (claims.probe) return rpcError(id, -32001, "This is GEL's probe key: it can list the tools but not call them.");
    if (!isPlainObject(params)) return rpcError(id, -32602, 'missing params');
    const name = params.name;
    if (typeof name !== 'string' || name === '') return rpcError(id, -32602, 'missing tool name');
    if (!MCP_TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, 'unknown tool');
    const args = isPlainObject(params.arguments) ? params.arguments : {};
    // Waiting for a yes must not use up the calls for real work (ADR 0154), so request_status is neither counted nor recorded.
    const counted = claims.agent && name !== 'request_status';
    // An outside agent has a daily limit, and each call leaves one row: connector, action, result code (never args or answers).
    if (counted && (await overDailyLimit(ctx, claims.agent))) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ error: 'daily_limit' }) }], isError: true } };
    }
    const out = await toolCall(ctx, claims, name, args);
    if (counted) {
      const target = name === 'call' || name === 'describe' ? String(args.connector ?? '') : '';
      await recordCall(ctx, claims.agent, target || '-', name === 'call' ? String(args.action ?? '') : name, out.status);
    }
    return {
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: JSON.stringify(out.body) }], isError: out.status >= 400 },
    };
  }
  return rpcError(id, -32601, 'method not found');
}

export async function handleMcp(req, ctx, claims) {
  const read = await readJsonBody(req);
  if (read.tooLarge) return json(413, rpcError(null, -32600, 'request too large'));
  if (read.invalid) return json(400, rpcError(null, -32700, 'parse error'));
  const body = read.body;
  const batch = Array.isArray(body);
  // JSON-RPC 2.0: an empty batch is an Invalid Request and gets one error response.
  if (batch && body.length === 0) return json(200, rpcError(null, -32600, 'invalid request'));
  // A batch is bounded: each tools/call can fan out upstream calls, so one request may not carry an unbounded number.
  if (batch && body.length > MCP_BATCH_MAX) return json(400, rpcError(null, -32600, `batch larger than ${MCP_BATCH_MAX} messages`));
  const replies = [];
  for (const msg of batch ? body : [body]) {
    const reply = await oneMessage(ctx, claims, msg);
    if (reply) replies.push(reply);
  }
  if (replies.length === 0) return new Response(null, { status: 202, headers: { 'cache-control': NO_STORE } });
  return json(200, batch ? replies : replies[0]);
}
