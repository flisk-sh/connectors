// GET /embed: the "My connections" widget, an iframe that a Flisk app embeds.
//
// The frame is a small self-contained page (inline CSS and JS, no external scripts). It sends no cookies
// and reads none. The parent app posts the fa1 app token to it with postMessage; the frame accepts that
// only from the allow-listed parent origins below. The frame then calls POST /embed/api/connections with the
// token in the JSON body (never in a URL). Connect buttons post {type: "flisk-connect", name} back to the
// parent, which does the top-level POST to /connect/<name>/start itself. The frame never navigates.

import { limitClaims } from './app-policy.js';
import { verifyAppToken, AppTokenError } from './app-token.js';
import { VaultUnavailable, vaultKey } from './vault.js';
import { listConnections } from './connections.js';
import { FLISK_SANS_CSP, FLISK_SANS_LINK, appSecrets, json } from './http.js';

export const EMBED_PARENT_ORIGINS = [
  'https://chat.flisk.si',
  'https://account.flisk.si',
  'https://build.flisk.si',
  'https://code.flisk.si',
];

// The only Origin allowed to call the body-token route (the frame itself, served from this origin).
export const EMBED_SELF_ORIGIN = 'https://connectors.flisk.si';

export const EMBED_CSP =
  `default-src 'none'; script-src 'unsafe-inline'; ${FLISK_SANS_CSP}; connect-src 'self'; ` +
  `frame-ancestors ${EMBED_PARENT_ORIGINS.join(' ')}`;

// Headers for the widget page: no cookies, nothing cached, framed only by the four apps.
export function embedHeaders() {
  return {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': EMBED_CSP,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };
}

const PAGE_SCRIPT = `
(function () {
  var PARENT_ORIGINS = ${JSON.stringify(EMBED_PARENT_ORIGINS)};
  var parentOrigin = null;
  var token = null;
  var list = document.getElementById('list');
  var msg = document.getElementById('msg');

  function say(text) {
    msg.textContent = text || '';
  }

  function label(status) {
    if (status === 'connected') return 'Connected';
    if (status === 'needs_reconnect') return 'Needs reconnect';
    if (status === 'not_connected') return 'Not connected';
    if (status === 'available') return 'Available';
    if (status === 'not_wired') return 'Not available yet';
    if (status === 'not_available') return 'Not available yet';
    return status;
  }

  function render(connections) {
    list.textContent = '';
    if (!connections.length) {
      say('No connectors yet.');
      return;
    }
    say('');
    connections.forEach(function (c) {
      var row = document.createElement('li');
      row.className = 'row';
      var name = document.createElement('span');
      name.className = 'name';
      name.textContent = c.title || c.name;
      var status = document.createElement('span');
      status.className = 'status status-' + c.status;
      status.textContent = label(c.status);
      row.appendChild(name);
      row.appendChild(status);
      if (c.status === 'not_connected' || c.status === 'needs_reconnect') {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = c.status === 'needs_reconnect' ? 'Reconnect' : 'Connect';
        btn.addEventListener('click', function () {
          if (!parentOrigin) return;
          window.parent.postMessage({ type: 'flisk-connect', name: c.name }, parentOrigin);
        });
        row.appendChild(btn);
      }
      list.appendChild(row);
    });
  }

  function load() {
    say('Loading connections...');
    fetch('/embed/api/connections', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ t: token })
    }).then(function (res) {
      if (!res.ok) throw new Error('status ' + res.status);
      return res.json();
    }).then(function (data) {
      render((data && data.connections) || []);
    }).catch(function () {
      list.textContent = '';
      say('Could not load connections.');
    });
  }

  window.addEventListener('message', function (event) {
    if (PARENT_ORIGINS.indexOf(event.origin) === -1) return;
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.type !== 'flisk-connections-token' || typeof data.token !== 'string') return;
    parentOrigin = event.origin;
    token = data.token;
    load();
  });
})();
`;

export function embedPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>My connections</title>
${FLISK_SANS_LINK}
<style>
  :root { color-scheme: light dark; --fg: #1d1d1f; --muted: #6e6e73; --line: #d2d2d7; --accent: #0066cc; --bg: #ffffff; }
  @media (prefers-color-scheme: dark) { :root { --fg: #f5f5f7; --muted: #a1a1a6; --line: #3a3a3c; --accent: #4da3ff; --bg: #1c1c1e; } }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); font: 400 14px/1.4 "Flisk Sans", -apple-system, system-ui, sans-serif; }
  .wrap { padding: 12px 16px; }
  h1 { font-size: 15px; margin: 0 0 8px; font-weight: 450; letter-spacing: -0.016em; }
  ul { list-style: none; margin: 0; padding: 0; }
  .row { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-top: 1px solid var(--line); }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .status { color: var(--muted); font-size: 12px; }
  .status-connected { color: #1e7e34; }
  .status-needs_reconnect { color: #b35c00; }
  .status-not_available { color: var(--muted); }
  button { font: inherit; font-size: 13px; color: var(--accent); background: transparent; border: 1px solid var(--accent); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
  #msg { color: var(--muted); padding: 8px 0; min-height: 1em; }
</style>
</head>
<body>
<div class="wrap">
  <h1>My connections</h1>
  <div id="msg">Waiting for the app...</div>
  <ul id="list"></ul>
</div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}

// GET /embed
export function embedResponse(req) {
  if (req.method !== 'GET') return json(405, { error: 'method' });
  return new Response(embedPage(), { status: 200, headers: embedHeaders() });
}

// POST /embed/api/connections: the one browser-callable route. The fa1 token comes in the JSON body.
// Same answer as GET /api/connections.
export async function embedConnections(req, env, deps) {
  if (req.method !== 'POST') return json(405, { error: 'method' });
  if (req.headers.get('Origin') !== EMBED_SELF_ORIGIN) return json(403, { error: 'origin' });

  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'json' });
  }
  const t = body && typeof body === 'object' ? body.t : undefined;
  if (typeof t !== 'string') return json(401, { error: 'unauthorized' });

  let claims;
  try {
    claims = limitClaims(deps, await verifyAppToken(t, { secrets: appSecrets(env), now: deps.now() }));
  } catch (err) {
    if (err instanceof AppTokenError) return json(401, { error: 'unauthorized', reason: err.reason });
    throw err;
  }
  if (!claims.scopes.includes('read')) return json(403, { error: 'scope' });

  try {
    vaultKey(env);
    return json(200, { connections: await listConnections(env.DB, claims.login, deps.catalog, { anon: claims.anon, env, app: claims.app }) });
  } catch (err) {
    if (err instanceof VaultUnavailable) return json(503, { error: 'vault_unavailable' });
    throw err;
  }
}
