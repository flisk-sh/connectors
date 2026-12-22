// Fleet (fleet.flisk.si): the user's sandbox computers (pods), run with the user's own provider keys, which stay in fleet (ADR 0110).
// Ported from chat's src/fleet.js. Every call is signed for the user and one action (src/fleet-proof.js).
// Actions: pod_create (spend); pod_run, pod_write_file, pod_share, pod_stop (write); pod_read_file, pod_list, connections, providers (read).
// The gateway answers spend and write actions with a pending id, so this adapter runs them only after a person approved them.
// The fetch is the gateway's, so tests stub it. Redirects are refused. The key is never returned or logged.
import { fleetProof, fleetReady } from '../fleet-proof.js';
import { wroteRow } from '../github-id.js';

const DEFAULT_URL = 'https://fleet.flisk.si';
const MAX_CONTENT_BYTES = 256 * 1024; // fleet moves at most 256 KB per call (chat's FILE_PART_CHARS keeps parts under it)
// The gateway's byte cap on a call's args, per action (above its 64 KB default). JSON writes a quote, newline or control character
// in up to 6 bytes, so a 256 KB content can take 6x that in args; the content itself is still refused over 256 KB (approvalSummary).
export const MAX_ARGS_BYTES = { pod_write_file: 6 * MAX_CONTENT_BYTES + 4 * 1024 };
const RUN_TIMEOUT_SECONDS = 60; // sent as "timeout" on pod_run; fleet stops the command then
// Bound on every call to fleet: above the 60 s pod_run timeout, so a slow command is answered by fleet, not cut off here.
export const FLEET_TIMEOUT_MS = 90_000;
const MAX_ORDER = 10;
// Keys and secrets never go back to the caller, even when fleet sends them: fleet() strips them from every answer.
const SECRET_NAME = /key|token|secret|password/i;
const PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ENCODER = new TextEncoder();
// A UTF-16 code unit that is half of a pair with no partner. Fleet and the engine refuse such text ("illegal UTF-16 sequence"), so it is a 400 here.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// The route table, one row per action (the catalog's http must match it; the test checks that).
export const ROUTES = {
  pod_create: ['POST', '/v1/pods'],
  pod_run: ['POST', '/v1/pods/{id}/run'],
  pod_write_file: ['PUT', '/v1/pods/{id}/files'],
  pod_read_file: ['GET', '/v1/pods/{id}/files'],
  pod_share: ['POST', '/v1/pods/{id}/public'],
  pod_stop: ['DELETE', '/v1/pods/{id}'],
  pod_list: ['GET', '/v1/pods'],
  connections: ['GET', '/v1/connections'],
  providers: ['GET', '/v1/prices'],
};

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const unavailable = (message) => Object.assign(new Error(message), { status: 503 });

// FLEET_URL is an https override for staging only; anything else falls back to fleet.flisk.si.
function base(env) {
  const v = env && typeof env.FLEET_URL === 'string' ? env.FLEET_URL : '';
  return /^https:\/\/[^\s]+$/.test(v) ? v.replace(/\/+$/, '') : DEFAULT_URL;
}

// Any id without spaces or ?# (it is URL-encoded when it goes in a path, so a slash cannot change the route).
// "." and ".." are refused too: encodeURIComponent leaves dots alone, and a dot segment would normalise the path to a non-pod route.
function podId(v) {
  if (typeof v !== 'string' || !/^[^\s?#]{1,200}$/.test(v) || v === '.' || v === '..' || LONE_SURROGATE.test(v)) {
    throw bad('id must be the pod id from pod_list or pod_create');
  }
  return v;
}

function text(v, name, max) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw bad(`${name} must be 1 to ${max} characters`);
  if (LONE_SURROGATE.test(v)) throw bad(`${name} must be valid text (no unpaired UTF-16 surrogate)`);
  return v;
}

// A whole number from lo to hi, or the default when the caller left it out. Fractions are refused: cpu and ram are whole vCPUs and GB.
function num(v, name, lo, hi, fallback) {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw bad(`${name} must be a whole number from ${lo} to ${hi}`);
  return v;
}

// One request to fleet, as the user. The raw answer, whatever its status: callers that need the status (pod_stop) read it here.
// action picks the method and is what the call is signed for; path is its route with the id filled in.
async function fleetRaw(ctx, action, path, body, login, why = 'approved') {
  if (!fleetReady(ctx.env)) throw unavailable('fleet is not configured');
  const url = base(ctx.env);
  // The price list is public: fleet has no action for it, so it gets no token.
  const proof = action === 'providers' ? {} : await fleetProof(ctx.env, url, { login, githubId: ctx.githubId, action, why });
  let res;
  try {
    res = await ctx.fetch(`${url}${path}`, {
      method: ROUTES[action][0],
      signal: AbortSignal.timeout(FLEET_TIMEOUT_MS),
      headers: {
        ...proof,
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'flisk-connectors',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
  } catch (err) {
    // The bound ran out: fleet is slow or hung. A 504 tells the caller it was a timeout, not a bad answer.
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw Object.assign(new Error('fleet did not answer in time'), { status: 504 });
    }
    throw err;
  }
  return res;
}

// One call to fleet, as the user. Any answer that is not 2xx is a 502 for the caller: the body is not passed on,
// and a redirect (3xx, refused by redirect: 'manual') is never treated as success.
// 204 has no body, so it stays a success with null.
async function answer(res) {
  if (res.status < 200 || res.status > 299) throw Object.assign(new Error(`fleet answered ${res.status}`), { status: 502 });
  const data = await res.json().catch(() => null);
  return withoutSecrets(data);
}

async function fleet(ctx, action, path, body, login) {
  return answer(await fleetRaw(ctx, action, path, body, login));
}

// The fleet_pods ledger (ADR 0110, migration step 2). A computer the adapter starts is written down here, so the hourly cleanup
// (src/fleet-cleanup.js) stops it when it is due. The two hours match chat's podTracker.started, which wrote the same window.
const LEDGER_HOURS = 2;
// fleet answers these to a pod_stop when the pod is stopped or was already gone: the row is then no longer needed.
const STOPPED = new Set([200, 404, 410]);

// A fleet answer can name a pod id that another login already owns (a hostile or buggy fleet). The upsert only takes a row
// this login owns: a foreign-owned id changes no row, and that throws, so the caller stops the new pod and the other row stays.
async function recordPod(ctx, id, login) {
  const now = new Date();
  const until = new Date(now.getTime() + LEDGER_HOURS * 3600_000).toISOString();
  const res = await ctx.db
    .prepare(
      'INSERT INTO fleet_pods (id, login, url, created, until, github_id) VALUES (?, ?, NULL, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET url = NULL, created = excluded.created, until = excluded.until, github_id = excluded.github_id ' +
        'WHERE fleet_pods.login = excluded.login ' +
        'AND (fleet_pods.github_id IS NULL OR excluded.github_id IS NULL OR fleet_pods.github_id = excluded.github_id)',
    )
    .bind(id, login, now.toISOString(), until, ctx.githubId ?? null)
    .run();
  const changed = res && res.meta ? res.meta.changes : (res && res.changes) || 0;
  if (changed === 0) throw new Error('fleet_pods id is owned by another login');
  await wroteRow(ctx.db, login, ctx.githubId);
}

// Only the caller's own row: a 404 from fleet for another login's pod must not delete that login's ledger row (the cron would then
// never stop the pod).
async function forgetPod(ctx, id, login) {
  await ctx.db
    .prepare('DELETE FROM fleet_pods WHERE id = ?1 AND login = ?2 AND (github_id IS NULL OR ?3 IS NULL OR github_id = ?3)')
    .bind(id, login, ctx.githubId ?? null)
    .run();
}
// Every answer from fleet goes through this: any field, at any depth, whose name looks like a key, token, secret or password is dropped.
export function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_NAME.test(k)) continue;
    out[k] = withoutSecrets(v);
  }
  return out;
}

// The share URL fleet answers with, rewritten to the app host (https://name-3000.app.flisk.si instead of the provider's address).
export function friendlyUrl(url, appHost) {
  const m = /^https:\/\/([a-z0-9-]+-\d{2,5})\.preview\.box\.upstash\.com(\/.*)?$/.exec(String(url || ''));
  return m && /^[a-z0-9.-]+$/.test(appHost || '') ? `https://${m[1]}.${appHost}${m[2] || ''}` : url;
}

// The provider list keeps names and prices, and drops any field whose name looks like a key or a token.
function safePrice(row) {
  const out = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (SECRET_NAME.test(k)) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

// Connected means fleet says so; a key in the answer is never copied.
const isConnected = (v) => v === true || (v !== null && typeof v === 'object' && (v.connected === true || v.status === 'connected'));

// The body fleet gets for pod_create, checked. Pure: no call is made, so the approval summary can use it too.
export function podCreateBody(input) {
  const body = {
    cpu: num(input.cpu, 'cpu', 1, 16, 2),
    ram: num(input.ram, 'ram', 1, 64, 4),
    public: input.public === undefined ? true : input.public,
  };
  if (typeof body.public !== 'boolean') throw bad('public must be true or false');
  if (input.order !== undefined) {
    if (!Array.isArray(input.order) || input.order.length > MAX_ORDER || input.order.some((p) => typeof p !== 'string' || !PROVIDER_ID.test(p))) {
      throw bad(`order must be up to ${MAX_ORDER} provider ids`);
    }
    if (input.order.length) body.order = input.order;
  } else if (input.provider !== undefined) {
    if (typeof input.provider !== 'string' || !PROVIDER_ID.test(input.provider)) throw bad('provider must be one provider id');
    body.order = [input.provider];
  }
  return body;
}

async function podCreate(ctx, input, login) {
  const data = await fleet(ctx, 'pod_create', ROUTES.pod_create[1], podCreateBody(input), login);
  const id = data && typeof data.id === 'string' ? data.id : '';
  if (ctx.db && id) {
    try {
      await recordPod(ctx, id, login);
    } catch {
      // The pod runs on fleet and no row names it, so ask fleet to stop it rather than leave it running. Best effort.
      await fleetRaw(ctx, 'pod_stop', `/v1/pods/${encodeURIComponent(id)}`, undefined, login, 'cleanup').catch(() => null);
      throw unavailable('could not record the new computer; fleet was asked to stop it');
    }
  }
  return data;
}

// The line a person reads before approving a write or spend (stored on the pending record, ADR 0110).
// Pure: it checks the args the way the call does and throws 400 for bad args, so a bad request is never parked for approval.
// Control, bidi-override and zero-width characters become spaces, so the approval line is one plain line
// that shows what will run (a U+202E could otherwise hide or reorder the command the approver reads).
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;
// A line break is shown as a visible marker, never a space: "ls\nRM -rf /" must not read as one command when the shell runs two.
const LINE_BREAKS = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;
const LINE_BREAK_MARK = '\u23ce';

export function approvalSummary(action, args) {
  const line = approvalLine(action, args);
  return typeof line === 'string' ? line.replace(LINE_BREAKS, LINE_BREAK_MARK).replace(UNSAFE_CHARS, ' ') : line;
}

// The first 200 code points of a command shown in an approval line, with a note when it is cut.
// Cut by code points, not UTF-16 units, so an emoji is never split into a lone surrogate.
function shownCommand(command) {
  const chars = Array.from(command);
  const shown = chars.slice(0, 200).join('');
  const cut = chars.length > 200 ? ` [truncated: ${chars.length} characters in all, first 200 shown]` : '';
  return `${shown}${cut}`;
}

function approvalLine(action, args) {
  const input = args && typeof args === 'object' ? args : {};
  switch (action) {
    case 'pod_create': {
      const b = podCreateBody(input);
      const where = b.order ? `providers in this order: ${b.order.join(', ')}` : 'the first provider fleet can use';
      const link = b.public ? 'a public link may be added later' : 'no public link';
      return `Start a sandbox computer with ${b.cpu} vCPU and ${b.ram} GB RAM on ${where}; ${link}. Cost: the provider bills it while it runs; stop it with pod_stop. Prices: the providers action.`;
    }
    case 'pod_run': {
      const command = text(input.command, 'command', 8000);
      return `Run a shell command in pod ${podId(input.id)} (it stops after 60 seconds): ${shownCommand(command)}`;
    }
    case 'pod_write_file': {
      const id = podId(input.id);
      const path = text(input.path, 'path', 512);
      if (typeof input.content !== 'string') throw bad('content must be text');
      const bytes = ENCODER.encode(input.content).length;
      if (bytes > MAX_CONTENT_BYTES) throw bad('content is over 256 KB: write it in parts');
      return `Write ${bytes} bytes to ${path} in pod ${id}`;
    }
    case 'pod_share': {
      const port = input.port;
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('port must be a whole number from 1 to 65535');
      if (input.startup !== undefined) {
        // The startup command runs in the pod once approved, so the approver sees it here.
        const startup = text(input.startup, 'startup', 2000);
        return `Give port ${port} of pod ${podId(input.id)} a public link and run this startup command in it: ${shownCommand(startup)}`;
      }
      return `Give port ${port} of pod ${podId(input.id)} a public link`;
    }
    case 'pod_stop':
      return `Stop pod ${podId(input.id)}; anything running in it ends`;
    default:
      return null;
  }
}

async function podShare(ctx, input, login) {
  const id = podId(input.id);
  const port = input.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('port must be a whole number from 1 to 65535');
  const startup = input.startup === undefined ? undefined : text(input.startup, 'startup', 2000);
  const data = await fleet(ctx, 'pod_share', `/v1/pods/${encodeURIComponent(id)}/public`, { port, startup }, login);
  const appHost = typeof ctx.env.APP_HOST === 'string' ? ctx.env.APP_HOST : '';
  if (data && typeof data.url === 'string') return { ...data, url: friendlyUrl(data.url, appHost) };
  return data;
}

// db is the D1 binding (the gateway passes env.DB). Without it no ledger row is written, as in the unit tests.
export async function call({ action, args, env, fetch, login, githubId, db }) {
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { env: env || {}, fetch, db, githubId };
  const pod = (route) => route.replace('{id}', () => encodeURIComponent(podId(input.id)));

  switch (action) {
    case 'pod_create':
      return podCreate(ctx, input, login);
    case 'pod_run': {
      const command = text(input.command, 'command', 8000);
      return fleet(ctx, 'pod_run', pod(ROUTES.pod_run[1]), { command, timeout: RUN_TIMEOUT_SECONDS }, login);
    }
    case 'pod_write_file': {
      const path = text(input.path, 'path', 512);
      const content = typeof input.content === 'string' ? input.content : null;
      if (content === null) throw bad('content must be text');
      if (ENCODER.encode(content).length > MAX_CONTENT_BYTES) throw bad('content is over 256 KB: write it in parts');
      return fleet(ctx, 'pod_write_file', pod(ROUTES.pod_write_file[1]), { path, content }, login);
    }
    case 'pod_read_file': {
      const path = text(input.path, 'path', 512);
      return fleet(ctx, 'pod_read_file', `${pod(ROUTES.pod_read_file[1])}?path=${encodeURIComponent(path)}`, undefined, login);
    }
    case 'pod_share':
      return podShare(ctx, input, login);
    case 'pod_stop': {
      const res = await fleetRaw(ctx, 'pod_stop', pod(ROUTES.pod_stop[1]), undefined, login);
      // Forgetting the row is best effort: if it fails, the cleanup calls pod_stop again later and fleet answers 404.
      if (ctx.db && STOPPED.has(res.status)) await forgetPod(ctx, podId(input.id), login).catch(() => null);
      // 404 and 410 mean the pod was already gone: the stop the caller asked for has happened, so it is a success, not a 502.
      if (res.status === 404 || res.status === 410) return { stopped: podId(input.id), alreadyStopped: true };
      return answer(res);
    }
    case 'pod_list': {
      const status = input.status === undefined ? '' : text(input.status, 'status', 40);
      const path = status ? `/v1/pods?status=${encodeURIComponent(status)}` : ROUTES.pod_list[1];
      return fleet(ctx, 'pod_list', path, undefined, login);
    }
    case 'connections': {
      const data = await fleet(ctx, 'connections', ROUTES.connections[1], undefined, login);
      const rows = data && typeof data.connections === 'object' && data.connections ? data.connections : {};
      return Object.fromEntries(Object.entries(rows).map(([name, v]) => [name, { connected: isConnected(v) }]));
    }
    case 'providers': {
      const data = await fleet(ctx, 'providers', ROUTES.providers[1], undefined, login);
      const rows = Array.isArray(data && data.prices) ? data.prices : [];
      return { size: data && typeof data.size === 'string' ? data.size : null, prices: rows.filter((r) => r && typeof r.provider === 'string').map(safePrice) };
    }
    default:
      throw bad(`unknown fleet-computers action: ${action}`);
  }
}
