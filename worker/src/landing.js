// The public face of connectors.flisk.si for a person who opens it in a browser: one static page and a health answer.
// Nothing here reads the database or a secret, so it costs one Worker request and nothing else.
import { json } from './http.js';

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flisk Connectors</title>
<meta name="description" content="The gateway where Flisk sites and AI agents reach other services. Every write waits for a person's yes.">
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#111}a{color:#0a5}code{background:#f2f2f2;padding:.1rem .3rem}</style>
</head>
<body>
<h1>Flisk Connectors</h1>
<p>This is the gateway where Flisk sites and AI agents reach other services, such as maps, GitHub or Linear. A model can read through it. Every write waits for a person's yes.</p>
<p>It is made for programs, so there is nothing to click here. An agent connects to <code>https://connectors.flisk.si/mcp</code>.</p>
<ul>
<li><a href="https://github.com/flisk-sh/connectors#readme">How it works and how to set it up</a></li>
<li><a href="https://account.flisk.si">Your Flisk account: see and end connections</a></li>
<li><a href="/health">Status</a></li>
</ul>
</body>
</html>`;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cache-control': 'public, max-age=300',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

// A response for "/" and "/health", or null for any other path.
export function landing(req, pathname) {
  if (pathname !== '/' && pathname !== '/health') return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'method' });
  if (pathname === '/health') return json(200, { status: 'ok' });
  return new Response(req.method === 'HEAD' ? null : PAGE, { status: 200, headers: HEADERS });
}
