// The public face of connectors.flisk.si for a person who opens it in a browser: one static page, its icon and a health answer.
// Nothing here reads the database or a secret, so it costs one Worker request and nothing else.
import { FLISK_BAR_CSP, FLISK_SANS_LINK, json } from './http.js';
import { FAVICON_ICO_BASE64 } from './icon.js'; // delivered from flisk-sh/flisk-emoji

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Flisk Connectors</title>
<link rel="canonical" href="https://connectors.flisk.si/">
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<meta name="description" content="The gateway where Flisk sites and AI agents reach other services. Every write waits for a person's yes.">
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

// A response for "/", "/health", "/favicon.ico", "/robots.txt" and "/sitemap.xml", or null for any other path.
export function landing(req, pathname) {
  if (pathname !== '/' && pathname !== '/health' && pathname !== '/favicon.ico' && !Object.hasOwn(CRAWLER_FILES, pathname)) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'method' });
  if (pathname === '/health') return json(200, { status: 'ok' });
  if (pathname === '/favicon.ico') return new Response(req.method === 'HEAD' ? null : FAVICON, { status: 200, headers: { 'content-type': 'image/x-icon', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' } });
  if (pathname !== '/') {
    const [type, body] = CRAWLER_FILES[pathname];
    return new Response(req.method === 'HEAD' ? null : body, { status: 200, headers: { 'content-type': type, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } });
  }
  return new Response(req.method === 'HEAD' ? null : PAGE, { status: 200, headers: HEADERS });
}
