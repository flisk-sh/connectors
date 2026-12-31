import { readCappedText } from '../http.js';

// Maps (maps.flisk.si, public and keyless, ADR 0107). Ported from chat's src/connectors.js (mcpCall, runMaps) and
// src/widgets.js (dayout). Actions: find_place and directions (MCP tools/call on /mcp), day_out (GET /api/dayout).
// Transport: the MAPS service binding when the platform gives one, else the gateway's fetch to MAPS_URL or the default.
// Only data comes back, never Markdown: the client package (connectors/client/maps.js) formats it for apps.
// The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

const BASE = 'https://maps.flisk.si';
const MCP_TIMEOUT_MS = 12000;
const DAYOUT_TIMEOUT_MS = 20000;
const PROFILES = ['car', 'bike', 'foot'];
const KM = [5, 10, 25, 50, 100];
const INTERESTS = ['rides', 'swimming', 'animals', 'museum', 'skating', 'christmas', 'fairytales', 'playground', 'bowling', 'active', 'sights'];
const DAY_AHEAD_MAX = 60;
const MAX_STEPS = 100;
const STEP_TEXT_MAX = 200;

const badInput = (message) => Object.assign(new Error(message), { status: 400 });
const upstream = (message) => Object.assign(new Error(message), { status: 502 });
// A rate limit from maps.flisk.si: a 429 that keeps the upstream retry-after, so the caller can back off (as the generic GET path does).
const rateLimited = (message, retryAfter) => Object.assign(new Error(message), { status: 429, retryAfter: retryAfter || '' });
const upstreamFailure = (res, message) => (res.status === 429 ? rateLimited(message, res.headers && res.headers.get ? res.headers.get('retry-after') : '') : upstream(message));
// The most bytes an upstream answer may have (the generic GET path's cap). A larger body is a 502, never buffered whole.
const ANSWER_MAX_BYTES = 200000;
const bodyText = async (res) => {
  const text = await readCappedText(res, ANSWER_MAX_BYTES).catch(() => '');
  if (text === null) throw upstream('answer too large');
  return text;
};
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
// Cut by code points, so an emoji at the limit is kept whole rather than left as a lone surrogate.
const str = (v, n) => (typeof v === 'string' ? Array.from(v.trim()).slice(0, n).join('') : '');
// A request string checked against its documented limit: refused with a 400 when over, never cut short.
// The limit counts characters (code points), so an emoji is one character, not the two UTF-16 units .length would count.
const inputStr = (v, n, label) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (Array.from(s).length > n) throw badInput(`${label} must be 1 to ${n} characters`);
  return s;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isMapsLink = (u) => typeof u === 'string' && /^https:\/\/maps\.flisk\.si\//.test(u);
const isHttpsLink = (u) => typeof u === 'string' && /^https:\/\//.test(u);

// MAPS_URL (platform env, https only, for staging) replaces the default origin.
function baseOf(env) {
  const v = env && typeof env.MAPS_URL === 'string' ? env.MAPS_URL : '';
  return /^https:\/\/[^\s]+$/.test(v) ? v.replace(/\/+$/, '') : BASE;
}

// The MAPS service binding (flisk-maps, ADR 0107) when the platform gives one: a Worker on the same zone cannot
// fetch maps.flisk.si publicly, so the binding is the route. Without it, the fetch the gateway passes in.
function transportOf(env, fetchImpl) {
  const binding = env && env.MAPS;
  if (binding && typeof binding.fetch === 'function') return (url, init) => binding.fetch(url, init);
  return fetchImpl;
}

// One MCP tools/call. Answers may be JSON or an SSE stream ("data:" lines). A tool that reports isError is a notice
// (nothing found, a message to show), not a failure.
export async function mcpCall(fetchImpl, base, tool, args, timeoutMs = MCP_TIMEOUT_MS) {
  let res;
  try {
    res = await fetchImpl(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw upstream('no answer');
  }
  if (!res || !res.ok) throw res ? upstreamFailure(res, `HTTP ${res.status}`) : upstream('HTTP none');
  const raw = await bodyText(res);
  let j = null;
  try {
    j = JSON.parse(raw);
  } catch {
    const line = raw.split('\n').find((l) => l.startsWith('data:'));
    try {
      j = JSON.parse(line.slice(5));
    } catch {
      throw upstream('unreadable answer');
    }
  }
  const out = j && j.result;
  // maps.flisk.si's error text is its own data: it is never passed on (a JSON-RPC error may carry any words), only a fixed phrase.
  if (!out) throw upstream(j && j.error ? 'upstream returned an error' : 'no result');
  const text = (out.content || []).filter((c) => c && c.type === 'text').map((c) => c.text).join('\n');
  if (out.isError) return { notice: str(text, 300) || 'nothing found' };
  let data = out.structuredContent;
  if (!data) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  return { text, data };
}

// directions: the summary line, the steps (text and metres), and the map link when it is a maps.flisk.si link.
async function directions(input, ctx) {
  const from = inputStr(input.from, 120, 'from');
  const to = inputStr(input.to, 120, 'to');
  if (!from || !to) throw badInput('from and to are needed: place names or lon,lat');
  const profile = input.profile === undefined ? 'car' : input.profile;
  if (!PROFILES.includes(profile)) throw badInput('profile must be car, bike or foot');
  const r = await mcpCall(ctx.fetch, ctx.base, 'get_directions', { from, to, profile });
  if (r.notice) return { notice: r.notice };
  const lines = String(r.text || '').split('\n');
  const meters = (l) => Number((/\((\d+) m\)\s*$/.exec(l) || [])[1] || 0);
  // Upstream routes can run to thousands of steps: at most MAX_STEPS come back, each text cut to STEP_TEXT_MAX.
  // The metres are read from the full line before the text is cut.
  const steps = lines
    .filter((l) => /^\d+\. /.test(l))
    .slice(0, MAX_STEPS)
    .map((l) => ({ text: str(l.replace(/^\d+\. /, ''), STEP_TEXT_MAX), meters: meters(l.replace(/^\d+\. /, '')) }));
  const link = (lines.find((l) => l.startsWith('Open on the map:')) || '').replace('Open on the map:', '').trim();
  return {
    summary: str(lines[0], 200),
    from,
    to,
    profile,
    steps,
    mapUrl: isMapsLink(link) ? link : '',
  };
}

// find_place: up to 5 places with a name, an address, a kind and a maps.flisk.si map link.
async function findPlace(input, ctx) {
  const q = inputStr(input.q, 200, 'q');
  if (!q) throw badInput('q must say what to find');
  const r = await mcpCall(ctx.fetch, ctx.base, 'find_place', { q });
  if (r.notice) return { notice: r.notice };
  const list = r.data && Array.isArray(r.data.places) ? r.data.places : [];
  const places = list
    .slice(0, 5)
    .map((p) => ({
      name: str(p && p.name, 100),
      address: str(p && p.address, 160),
      kind: str(p && p.kind, 40),
      mapUrl: p && isMapsLink(p.map_url) ? p.map_url : '',
    }))
    .filter((p) => p.name);
  return { q, places };
}

// Absent, text or a list are the only shapes day_out accepts for kids and want; anything else would be silently dropped.
const isListOrText = (v) => v === undefined || v === null || typeof v === 'string' || Array.isArray(v);

// The day-out inputs, checked the way the gateway needs them. kids and want may be lists or comma separated text.
export function cleanDayOut(input) {
  const near = inputStr(input.near, 100, 'near');
  if (!near) throw badInput('near is needed: a place name or lat,lon');

  let date = '';
  if (input.date !== undefined && input.date !== '') {
    if (typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw badInput('date must be YYYY-MM-DD');
    const [y, m, d] = input.date.split('-').map(Number);
    if (new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) !== input.date) throw badInput('date is not a real calendar date');
    const today = new Date().toISOString().slice(0, 10);
    const ahead = (Date.parse(input.date) - Date.parse(today)) / 864e5;
    if (!(ahead >= 0 && ahead <= DAY_AHEAD_MAX)) throw badInput(`date must be today to ${DAY_AHEAD_MAX} days ahead`);
    date = input.date;
  }

  // A number or a numeric string only: null and booleans are refused, the way km is.
  const adults = input.adults === undefined ? 2 : typeof input.adults === 'number' ? input.adults : typeof input.adults === 'string' && input.adults.trim() !== '' ? Number(input.adults) : NaN;
  if (!Number.isInteger(adults) || adults < 0 || adults > 20) throw badInput('adults must be a whole number, 0 to 20');

  // A bare number (kids: 5) is refused, not dropped: only text or a list says who is coming.
  if (!isListOrText(input.kids)) throw badInput('kids must be ages, whole numbers 0 to 17, as a list or comma separated text');
  // A list may hold numbers or numeric strings (['3', '7']); the text form is split on commas.
  const kidList = typeof input.kids === 'string' ? input.kids.split(',').map((k) => k.trim()).filter(Boolean) : Array.isArray(input.kids) ? input.kids : [];
  const kids = kidList.map((k) => (typeof k === 'string' && /^\d+$/.test(k) ? Number(k) : k));
  // More than 12 is refused, not cut: the catalog documents up to 12.
  if (kids.length > 12) throw badInput('kids takes up to 12 ages');
  if (!kids.every((k) => Number.isInteger(k) && k >= 0 && k <= 17)) throw badInput('kids must be ages, whole numbers 0 to 17');

  const km = input.km === undefined ? 25 : Number(input.km);
  if (!KM.includes(km)) throw badInput('km must be 5, 10, 25, 50 or 100');

  if (!isListOrText(input.want)) throw badInput('want must be a list of interests, or comma separated text');
  const wantList = (typeof input.want === 'string' ? input.want.split(',') : Array.isArray(input.want) ? input.want : [])
    .map((w) => String(w).trim().toLowerCase())
    .filter(Boolean);
  // An unknown interest is refused, not dropped (it would query all places); an empty want still means all.
  if (wantList.some((w) => !INTERESTS.includes(w))) throw badInput(`want must be among ${INTERESTS.join(', ')}`);
  const want = wantList;

  let indoor = false;
  if (input.indoor === true || input.indoor === 'true') indoor = true;
  else if (input.indoor !== undefined && input.indoor !== false && input.indoor !== 'false') throw badInput('indoor must be true or false');

  return { near, date, adults, kids, km, want, indoor };
}

const placeOf = (p) => ({
  name: str(p && p.name, 120),
  kind: str(p && p.kind, 40),
  km: num(p && p.km),
  facts: (p && Array.isArray(p.facts) ? p.facts : []).map((f) => str(f, 80)).slice(0, 6),
  why: str(p && p.why, 120),
  town: str(p && p.town, 60),
  hours: str(p && p.hours, 200),
  web: p && isHttpsLink(p.web) ? str(p.web, 300) : '',
  mapUrl: p && isMapsLink(p.map_url) ? str(p.map_url, 400) : '',
});

// day_out: GET /api/dayout, normalised. Places with no name are dropped; left-out places need a reason.
async function dayOut(input, ctx) {
  const v = cleanDayOut(input);
  const q = new URLSearchParams({ near: v.near, adults: String(v.adults), km: String(v.km), limit: '8' });
  if (v.date) q.set('date', v.date);
  if (v.kids.length) q.set('kids', v.kids.join(','));
  if (v.want.length) q.set('want', v.want.join(','));
  if (v.indoor) q.set('indoor', 'true');

  let r;
  try {
    r = await ctx.fetch(`${ctx.base}/api/dayout?${q}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(DAYOUT_TIMEOUT_MS),
    });
  } catch {
    throw upstream('maps.flisk.si did not answer');
  }
  const d = parseJson(await bodyText(r));
  // 400, 404 and 422 are the caller's input (an unknown place, a bad parameter): the upstream message goes back as a 400.
  // Any other non-2xx is the upstream failing, so it stays a 502.
  // The upstream text is not passed on (it is untrusted, and is not wrapped): the caller gets a fixed phrase.
  if (!r.ok && [400, 404, 422].includes(r.status)) throw badInput('maps.flisk.si refused the request');
  if (r.status === 429) throw upstreamFailure(r, 'HTTP 429');
  if (!r.ok) throw upstream('maps.flisk.si answered with an error');
  if (!d || !Array.isArray(d.places)) throw upstream('maps.flisk.si sent no places');

  return {
    near: str(d.near && d.near.name, 100),
    date: str(d.date, 10),
    weather: str(d.weather && d.weather.weather, 10),
    rain: num(d.weather && d.weather.rain),
    tmax: num(d.weather && d.weather.tmax),
    km: num(d.km) ?? v.km,
    count: num(d.count) ?? 0,
    kids: v.kids,
    adults: v.adults,
    places: d.places.map(placeOf).filter((p) => p.name),
    left: (Array.isArray(d.left_out) ? d.left_out : []).map(placeOf).filter((p) => p.name && p.why).slice(0, 5),
    mapUrl: isMapsLink(d.map_url) ? str(d.map_url, 300) : `${BASE}/`,
    built: d.coverage === 'built',
  };
}

// The gateway calls this. action is the catalog id; anything else is refused.
export async function call({ action, args, env, fetch: fetchImpl }) {
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { fetch: transportOf(env, fetchImpl), base: baseOf(env) };
  if (action === 'find_place') return findPlace(input, ctx);
  if (action === 'directions') return directions(input, ctx);
  if (action === 'day_out') return dayOut(input, ctx);
  throw badInput(`unknown maps action: ${action}`);
}
