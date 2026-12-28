// The public face of connectors.flisk.si for a person who opens it in a browser: one static page, its icon and a health answer.
// Nothing here reads the database or a secret, so it costs one Worker request and nothing else.
import { FLISK_BAR_CSP, FLISK_SANS_LINK, json } from './http.js';
import { FAVICON_ICO_BASE64 } from './icon.js'; // delivered from flisk-sh/flisk-emoji
import ETHICS_RULES from '../../ethics/rules.json';

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flisk Connectors</title>
<link rel="canonical" href="https://connectors.flisk.si/">
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<meta name="description" content="The gateway where Flisk sites and AI agents reach other services. Every write waits for a person's yes.">
<meta property="og:type" content="website">
<meta property="og:title" content="Flisk Connectors">
<meta property="og:description" content="The gateway where Flisk sites and AI agents reach other services. Every write waits for a person's yes.">
<meta property="og:url" content="https://connectors.flisk.si/">
<meta property="og:image" content="https://connectors.flisk.si/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
${FLISK_SANS_LINK}
<style>body{font:400 16px/1.5 "Flisk Sans",system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;color:#111}h1{font-weight:450;letter-spacing:-.016em}a{color:#0a5}code{font-family:ui-monospace,Menlo,monospace;background:#f2f2f2;padding:.1rem .3rem}.note{font-size:14px;color:#555;margin-top:2rem}</style>
<script src="https://flisk.si/assets/bar.js" defer></script><script src="https://flisk.si/assets/footer.js" defer></script></head>
<body>
<h1>Flisk Connectors</h1>
<p>This is the gateway where Flisk sites and AI agents reach other services, such as maps, GitHub or Linear. A model can read through it. Every write waits for a person's yes.</p>
<p>It is made for programs, so there is nothing to click here. An agent connects to <code>https://connectors.flisk.si/mcp</code>.</p>
<ul>
<li><a href="https://github.com/flisk-sh/connectors#readme">How it works and how to set it up</a></li>
<li><a href="https://account.flisk.si">Your Flisk account: see and end connections</a></li>
<li><a href="/health">Status</a></li>
</ul>
<p class="note">The typeface Flisk Sans loads from GitHub (raw.githubusercontent.com, with its stylesheet from flisk.si), so GitHub receives your IP address.</p>
</body>
</html>`;

// A person who followed a wrong link gets a page with a way back.
const NOT_FOUND = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Page not found · Flisk Connectors</title>
${FLISK_SANS_LINK}
<style>:root{color-scheme:light dark}body{margin:0;font:400 17px/1.5 "Flisk Sans",system-ui,sans-serif}main{max-width:34rem;margin:20vh auto;padding:0 20px}h1{font-weight:450;letter-spacing:-.016em;line-height:1.2}a{color:inherit}</style>
<script src="https://flisk.si/assets/bar.js" defer></script>
</head>
<body>
<main>
<h1>Page not found</h1>
<p>There is no page at this address.</p>
<p><a href="/">Go to the front page</a></p>
</main>
</body>
</html>`;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': `default-src 'none'; ${FLISK_BAR_CSP.replace('img-src ', "img-src 'self' ")}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'cache-control': 'public, max-age=300',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const FAVICON = Uint8Array.from(atob(FAVICON_ICO_BASE64), (c) => c.charCodeAt(0));

// For search engines: the page above is the only one here.
const CRAWLER_FILES = {
  '/robots.txt': ['text/plain; charset=utf-8', 'User-agent: *\nAllow: /\n\nSitemap: https://connectors.flisk.si/sitemap.xml\n'],
  '/sitemap.xml': ['application/xml; charset=utf-8', '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://connectors.flisk.si/</loc></url>\n</urlset>\n'],
};

// The last answer of the Worker: a page for a person's browser, JSON for a program and for every /api/ address.
export function notFound(req, pathname) {
  const isPerson = (req.method === 'GET' || req.method === 'HEAD') && !pathname.startsWith('/api/') && (req.headers.get('accept') ?? '').includes('text/html');
  if (!isPerson) return json(404, { error: 'not_found' });
  return new Response(req.method === 'HEAD' ? null : NOT_FOUND, { status: 404, headers: { ...HEADERS, 'cache-control': 'no-store' } });
}

// The list of the ethics gate (ADR 0174), for our sites and GEL. They keep it for five minutes, so no cache may add much to that.
export const ETHICS_PATH = '/ethics/rules.json';
const ETHICS_BODY = JSON.stringify(ETHICS_RULES);
const ETHICS_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' };

// A response for "/", "/health", ETHICS_PATH, "/favicon.ico", "/robots.txt" and "/sitemap.xml", or null for any other path.
export function landing(req, pathname) {
  if (pathname !== '/' && pathname !== '/health' && pathname !== '/favicon.ico' && pathname !== ETHICS_PATH && !Object.hasOwn(CRAWLER_FILES, pathname)) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'method' });
  if (pathname === '/health') return json(200, { status: 'ok' });
  if (pathname === ETHICS_PATH) return new Response(req.method === 'HEAD' ? null : ETHICS_BODY, { status: 200, headers: ETHICS_HEADERS });
  if (pathname === '/favicon.ico') return new Response(req.method === 'HEAD' ? null : FAVICON, { status: 200, headers: { 'content-type': 'image/x-icon', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
  if (pathname !== '/') {
    const [type, body] = CRAWLER_FILES[pathname];
    return new Response(req.method === 'HEAD' ? null : body, { status: 200, headers: { 'content-type': type, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } });
  }
  return new Response(req.method === 'HEAD' ? null : PAGE, { status: 200, headers: HEADERS });
}
