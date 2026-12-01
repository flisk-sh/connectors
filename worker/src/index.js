// connectors.flisk.si: one Worker that owns every connector.
// Apps (chat, build, code, account) call it server to server with "Authorization: App <fa1 token>".
// This file is the core: GET /api/connections and POST /api/revoke-all. Other routes answer 404 for now.

import { CATALOG } from './catalog.generated.js';
import { createCatalog } from './catalog.js';
import { AppTokenError, verifyAppToken } from './app-token.js';
import { listConnections } from './connections.js';
import { VaultUnavailable, revokeAll, vaultKey } from './vault.js';

const NO_STORE = 'no-store';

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

let defaultCatalog;
export function defaultDeps() {
  defaultCatalog ||= createCatalog(CATALOG);
  return { fetch: (...args) => fetch(...args), now: () => Math.floor(Date.now() / 1000), catalog: defaultCatalog };
}

// Verify the App token and its scope. Returns {claims} or {response}.
async function authorize(req, env, deps, scope) {
  const header = req.headers.get('Authorization') || '';
  if (!header.startsWith('App ')) return { response: json(401, { error: 'unauthorized' }) };
  try {
    const claims = await verifyAppToken(header.slice(4).trim(), { secrets: appSecrets(env), now: deps.now() });
    if (!claims.scopes.includes(scope)) return { response: json(403, { error: 'scope' }) };
    return { claims };
  } catch (err) {
    if (err instanceof AppTokenError) return { response: json(401, { error: 'unauthorized', reason: err.reason }) };
    throw err;
  }
}

export async function handle(req, env, deps = {}) {
  const d = { ...defaultDeps(), ...deps };
  const url = new URL(req.url);
  const { pathname } = url;

  // Server to server only: a browser (any request carrying an Origin header) is refused.
  if ((pathname.startsWith('/api/') || pathname === '/mcp') && req.headers.has('Origin')) {
    return json(403, { error: 'browser_refused' });
  }

  try {
    if (pathname === '/api/connections') {
      if (req.method !== 'GET') return json(405, { error: 'method' });
      const auth = await authorize(req, env, d, 'read');
      if (auth.response) return auth.response;
      vaultKey(env);
      const connections = await listConnections(env.DB, auth.claims.login, d.catalog);
      return json(200, { connections });
    }

    if (pathname === '/api/revoke-all') {
      if (req.method !== 'POST') return json(405, { error: 'method' });
      const auth = await authorize(req, env, d, 'manage');
      if (auth.response) return auth.response;
      vaultKey(env);
      const revoked = await revokeAll(env.DB, auth.claims.login, d.now());
      return json(200, { revoked });
    }
  } catch (err) {
    if (err instanceof VaultUnavailable) return json(503, { error: 'vault_unavailable' });
    throw err;
  }

  return json(404, { error: 'not_found' });
}

export default {
  fetch(req, env, ctx) {
    return handle(req, env, defaultDeps());
  },
};
