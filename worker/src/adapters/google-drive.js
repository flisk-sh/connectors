// Google Drive (kind oauth, ADR 0103). The user approves drive.metadata.readonly once; the gateway passes their token.
// Actions: search_files (full-text search), open_file (exact name, returns the web link) and open_drive (a fixed URL, no call).
// Drive's q language: text inside '...' has \ and ' escaped, so user text cannot close the string.
// Errors: 401 makes the gateway refresh once, then ask for a reconnect. 403 insufficientPermissions is reported as 401
// (a missing scope needs a reconnect). 429 is a rate limit: it passes through as a 429 with Google's Retry-After, so the caller
// can back off (ADR 0103). Any other 403 or 5xx is a plain upstream error.
// Gated: nothing runs unless the Worker env has GDRIVE_ENABLED set to 'true' (default off, ADR 0103 step 1).
// The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

const FILES = 'https://www.googleapis.com/drive/v3/files';
const MY_DRIVE = 'https://drive.google.com/drive/my-drive';
const TIMEOUT_MS = 5000;
const MAX_TEXT = 200;
const MAX_FILES = 10;
const MAX_NAME = 300;
const MAX_MIME = 100;
const MAX_BODY_BYTES = 1024 * 1024;
const FIELDS = 'files(id,name,mimeType,webViewLink,modifiedTime)';

const fail = (status, message) => Object.assign(new Error(message), { status });

// Escapes a value for a Drive q string literal: backslash first, then the single quote.
export const escapeQ = (text) => String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

function text(value, name) {
  const s = typeof value === 'string' ? value.trim() : '';
  // Count code points, not UTF-16 units, so an emoji is one character as the catalog says.
  if (!s || [...s].length > MAX_TEXT) throw fail(400, `${name} must be 1 to ${MAX_TEXT} characters`);
  return s;
}

// Keeps a link only when it is an https URL with no credentials. Any other scheme (javascript:, data:, http:) or
// embedded user:password is dropped, so a caller that renders the link is never handed an executable or credentialed URL.
export function safeLink(value) {
  if (typeof value !== 'string') return null;
  let u;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  return value;
}
// Upstream text is untrusted (a file name can hold anything). Control characters, bidi overrides, zero-width characters
// and the BOM become spaces, and the value is cut by code point to max characters, the same as the other adapters.
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f​-\u200f\u202a-\u202e\u2066-\u2069﻿]/g;
export const cleanText = (value, max) =>
  Array.from(typeof value === 'string' ? value.replace(UNSAFE_CHARS, ' ') : '').slice(0, max).join('');

// One Drive file as the gateway answers it.
export function toFile(f) {
  return {
    id: typeof f.id === 'string' ? f.id : '',
    name: cleanText(f.name, MAX_NAME),
    mimeType: cleanText(f.mimeType, MAX_MIME),
    url: safeLink(f.webViewLink),
    modifiedTime: typeof f.modifiedTime === 'string' ? f.modifiedTime : null,
  };
}

// Reads the upstream body up to MAX_BODY_BYTES. A bigger body is a 502 and is never read in full.
async function readBounded(r) {
  const declared = Number(r.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw fail(502, 'Google Drive response too large');
  if (!r.body) return '';
  const reader = r.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw fail(502, 'Google Drive response too large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// Parses a bounded body as JSON. Returns null when it is not JSON.
async function readJson(r) {
  try {
    return JSON.parse(await readBounded(r));
  } catch (e) {
    if (e?.status) throw e;
    return null;
  }
}

// One GET on the Drive files endpoint. Throws an Error whose status tells the gateway what to do.
async function driveGet(fetchImpl, token, params) {
  let r;
  try {
    r = await fetchImpl(`${FILES}?${params}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw fail(502, 'Google Drive unreachable');
  }
  if (r.ok) {
    const j = await readJson(r);
    if (!j || typeof j !== 'object') throw fail(502, 'Google Drive gave no JSON');
    return j;
  }
  if (r.status === 401) throw fail(401, 'Google Drive refused the token');
  if (r.status === 403) {
    const body = await readJson(r).catch(() => null);
    const reasons = Array.isArray(body?.error?.errors) ? body.error.errors.map((e) => e?.reason) : [];
    if (reasons.includes('insufficientPermissions')) throw fail(401, 'Google Drive needs a new grant');
    throw fail(502, 'Google Drive refused the request (HTTP 403)');
  }
  if (r.status === 429) {
    // Keeps the upstream Retry-After (as sent, '' when absent); the gateway passes it to the caller as a 429 header.
    throw Object.assign(fail(429, 'Google Drive rate limit reached; try again later'), { retryAfter: r.headers.get('retry-after') || '' });
  }
  throw fail(502, `Google Drive HTTP ${r.status}`);
}

async function searchFiles(args, { fetch: fetchImpl, token }) {
  const query = text(args.query, 'query');
  const q = `fullText contains '${escapeQ(query)}' and trashed = false`;
  const j = await driveGet(fetchImpl, token, new URLSearchParams({ q, fields: FIELDS, pageSize: '10', orderBy: 'modifiedTime desc' }));
  const files = Array.isArray(j.files) ? j.files : [];
  return { files: files.slice(0, MAX_FILES).map(toFile) };
}

// open_file matches the name exactly, so edge spaces are part of it. The length and the all-space check use the
// trimmed value, but the original string goes to the q: "Report " must not be matched as "Report".
function exactName(value, name) {
  const raw = typeof value === 'string' ? value : '';
  const trimmed = raw.trim();
  if (!trimmed || [...trimmed].length > MAX_TEXT) throw fail(400, `${name} must be 1 to ${MAX_TEXT} characters`);
  return raw;
}

async function openFile(args, { fetch: fetchImpl, token }) {
  const name = exactName(args.name, 'name');
  const q = `name = '${escapeQ(name)}' and trashed = false`;
  const j = await driveGet(fetchImpl, token, new URLSearchParams({ q, fields: 'files(webViewLink)', pageSize: '1' }));
  const first = Array.isArray(j.files) ? j.files[0] : null;
  return { url: safeLink(first?.webViewLink) };
}

// Makes no call: the fixed My Drive URL.
const openDrive = () => ({ url: MY_DRIVE });

// The reason the gateway must refuse this adapter's calls now (503 at call time, never parked for approval), or null when they can run.
export function disabledReason(env) {
  return !env || env.GDRIVE_ENABLED !== 'true' ? 'Google Drive is not enabled yet' : null;
}

// The gateway calls this. action is the catalog id; anything else is refused.
export async function call({ action, args, env, fetch: fetchImpl, token }) {
  const reason = disabledReason(env);
  if (reason) throw fail(503, reason);
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { fetch: fetchImpl, token };
  if (action === 'search_files') return searchFiles(input, ctx);
  if (action === 'open_file') return openFile(input, ctx);
  if (action === 'open_drive') return openDrive();
  throw fail(400, `unknown google-drive action: ${action}`);
}
