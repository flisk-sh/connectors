// Shared HTTP helpers: JSON answers (always no-store), app-token checks, and the browser refusal.

import { AppTokenError, verifyAppToken } from './app-token.js';

export const NO_STORE = 'no-store';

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
    const claims = await verifyAppToken(header.slice(4).trim(), { secrets: appSecrets(env), now: deps.now() });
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
