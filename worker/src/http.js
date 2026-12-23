// Shared HTTP helpers: JSON answers (always no-store), app-token checks, and the browser refusal.

import { limitClaims } from './app-policy.js';
import { AppTokenError, verifyAppToken } from './app-token.js';

export const NO_STORE = 'no-store';

// Flisk Sans, the typeface of every Flisk page: one shared stylesheet on flisk.si, whose font files come from GitHub.
// The pages here have a strict CSP, so these two parts say what they let through.
export const FLISK_SANS_LINK = '<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">';
export const FLISK_SANS_CSP = "style-src 'unsafe-inline' https://flisk.si; font-src https://raw.githubusercontent.com";
// a page with the shared Flisk bar and footer (flisk-sh/gel ADR 0030): what they need on top of the typeface
export const FLISK_BAR_CSP = `script-src https://flisk.si https://flisk.sh; ${FLISK_SANS_CSP}; img-src https://flisk.si https://github.com; connect-src https://analytics.flisk.si`;

export function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': NO_STORE },
  });
}

// env.APP_SECRETS is a JSON object {"chat": "...", ...}. Anything unreadable means no app is trusted.
export function appSecrets(env) {
  try {
    const parsed = JSON.parse((env && env.APP_SECRETS) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// A guest (claims.anon, a chat visitor who is not signed in) may only read. Anything else answers 403 "sign in".
export const SIGN_IN = { error: 'sign in' };

// Verify the App token from "Authorization: App <token>". Returns {claims} or {response}.
// With a scope, a token lacking it is 403. Without one, the token is only verified.
// A guest passes only the read scope here; the gateway limits a guest's /api/call to kind none reads.
export async function authenticate(req, env, deps, scope = null) {
  const header = req.headers.get('Authorization') || '';
  if (!header.startsWith('App ')) return { response: json(401, { error: 'unauthorized' }) };
  try {
    const claims = limitClaims(deps, await verifyAppToken(header.slice(4).trim(), { secrets: appSecrets(env), now: deps.now() }));
    if (claims.anon && scope && scope !== 'read') return { response: json(403, SIGN_IN) };
    if (scope && !claims.scopes.includes(scope)) return { response: json(403, { error: 'scope' }) };
    return { claims };
  } catch (err) {
    if (err instanceof AppTokenError) return { response: json(401, { error: 'unauthorized', reason: err.reason }) };
    throw err;
  }
}

// Server to server only: any request carrying an Origin header on these paths is a browser.
export function isBrowserCall(req, pathname) {
  return (pathname.startsWith('/api/') || pathname === '/mcp') && req.headers.has('Origin');
}

// The most bytes a request body may have on /api/call and /mcp. A larger body is refused with 413 before it is parsed.
export const MAX_REQUEST_BYTES = 1024 * 1024;

// Reads the body of a Response or Request up to max bytes and returns its text, or null when it is larger. A declared
// content-length over the cap is refused before any byte is read, and a streamed body is cancelled as soon as it passes
// the cap, so an oversized body is never buffered whole. A read error throws.
export async function readCappedText(source, max) {
  const declared = source.headers && source.headers.get ? Number(source.headers.get('content-length')) : NaN;
  if (Number.isFinite(declared) && declared > max) return null;
  if (!source.body) {
    const bytes = new Uint8Array(await source.arrayBuffer());
    return bytes.byteLength > max ? null : new TextDecoder().decode(bytes);
  }
  const reader = source.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// The JSON body of a request, capped at MAX_REQUEST_BYTES. {tooLarge: true} past the cap, {invalid: true} when it is not JSON.
export async function readJsonBody(req) {
  let text;
  try {
    text = await readCappedText(req, MAX_REQUEST_BYTES);
  } catch {
    return { invalid: true };
  }
  if (text === null) return { tooLarge: true };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { invalid: true };
  }
}
