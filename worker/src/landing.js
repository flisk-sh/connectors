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
<style>
@font-face{font-family:Handjet;src:url(https://raw.githubusercontent.com/flisk-sh/gel/ad4ab189d0234542ebc16a4559298b046ad6f2b5/site/public/assets/handjet.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{color-scheme:light dark;--paper:light-dark(#fcfbf8,#10110f);--alt:light-dark(#f4f3ee,#161815);--card:light-dark(#fff,#1c1f1b);--ink:light-dark(#12130f,#f2f2ea);--dim:light-dark(#5b5e54,#a9aca0);--line:light-dark(#e3e1d8,#2b2e29);--dot:light-dark(#d9d6cb,#2c302a);--acc:light-dark(#0f6b46,#6ee7a0);--ok:light-dark(#166534,#6ee7a0);--warn:light-dark(#854d0e,#facc6b);--mono:"JetBrains Mono",ui-monospace,Menlo,monospace;--pad:clamp(20px,5.6vw,72px)}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:400 16px/1.5 "Flisk Sans",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-underline-offset:3px}
:focus-visible{outline:2px solid var(--acc);outline-offset:3px}
.skip{position:absolute;left:-9999px;top:8px;z-index:99;padding:8px 14px;background:var(--ink);color:var(--paper)}.skip:focus{left:8px}
.hd{border-bottom:1px solid var(--line)}
.top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 20px;min-height:64px;max-width:1280px;margin:0 auto;padding:0 var(--pad);font-size:14px}
.top a{padding:12px 0;text-decoration:none}.top nav{display:flex;gap:22px}.top nav a:hover{box-shadow:inset 0 -2px 0 var(--acc)}
.brand{font-size:17px;font-weight:600;letter-spacing:-.02em}
section{border-bottom:1px solid var(--line)}
.wrap{max-width:1232px;margin:auto;padding:72px calc(var(--pad) - 24px);border-inline:1px solid var(--line)}
.hero .wrap{display:grid;gap:40px 56px;padding-block:40px 56px;background:radial-gradient(circle,var(--dot) 1.05px,transparent 1.35px) 6px 6px/21.6px 21.6px}
.wrap>*{min-width:0}
h1{margin:0;font-size:clamp(42px,4.2vw,52px);line-height:1;font-weight:400;letter-spacing:-.05em}
.px{display:block;font-family:Handjet,sans-serif;font-weight:520;font-size:1.13em;line-height:.9;letter-spacing:-.02em;color:var(--acc);font-variation-settings:"ELSH" 2,"ELGR" 1}
h2{margin:0 0 24px;font-size:clamp(30px,3.4vw,42px);line-height:1.08;font-weight:400;letter-spacing:-.04em}
h3{margin:0;font-size:18px;line-height:1.3;font-weight:500;letter-spacing:-.02em}
.lede{margin:20px 0 24px;max-width:36ch;font-size:18px;color:var(--dim)}
.small{margin:0 0 6px;font-size:14px;font-weight:500}
pre{margin:0 0 24px;padding:14px 16px;overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:11px;font:14px/1.6 var(--mono)}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin:0}
.btn{display:inline-flex;align-items:center;min-height:52px;padding:10px 22px;border:1px solid var(--line);border-radius:11px;background:var(--card);font-weight:500;text-decoration:none}
.btn:hover{border-color:var(--ink)}.btn.main{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.cap{margin:0 0 16px;font:500 12px/1.4 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:var(--dim)}
.card{margin:0;padding:0 24px;list-style:none;background:var(--card);border:1px solid var(--line);border-radius:14px;box-shadow:0 18px 30px -26px #0009}
.card+.cap{margin-top:32px}
.card li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 20px;padding:16px 0}
.card li+li{border-top:1px solid var(--line)}
.card li div{flex:1 1 15rem;min-width:0}
.card p{margin:2px 0 0;font-size:14px;color:var(--dim)}
.tag{font:500 14px/1.4 var(--mono)}.runs{color:var(--ok)}.waits{color:var(--warn)}
.steps{display:grid;gap:32px 40px;margin:0;padding:0;list-style:none;counter-reset:s}
.steps li{counter-increment:s}.steps li::before{content:counter(s);display:block;margin-bottom:8px;font:500 44px/1 Handjet,var(--mono);color:var(--acc)}
.steps p{margin:6px 0 0;color:var(--dim)}
.note{max-width:1232px;margin:0 auto;padding:24px calc(var(--pad) - 24px);font-size:14px;color:var(--dim)}
@media(min-width:760px){.steps{grid-template-columns:repeat(3,1fr)}}
@media(min-width:981px){.hero .wrap{grid-template-columns:minmax(0,23rem) minmax(0,1fr)}}
@media(max-width:639px){.wrap{border-inline:0}.wrap,.note{padding-inline:20px}}
</style>
<script src="https://flisk.si/assets/bar.js" defer></script><script src="https://flisk.si/assets/footer.js" defer></script></head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="hd"><div class="top"><a class="brand" href="/">Flisk Connectors</a><nav aria-label="Flisk Connectors"><a href="https://account.flisk.si">Your connections</a><a href="/health">Status</a><a href="https://github.com/flisk-sh/connectors">GitHub</a></nav></div></div>
<main id="main" tabindex="-1">
<section class="hero"><div class="wrap">
<div>
<h1>Your agent asks. <span class="px">You say yes.</span></h1>
<p class="lede">One gateway from AI agents and Flisk sites to other services. Reading runs at once. Every write waits for a person's yes.</p>
<p class="small">Address for an agent</p>
<pre tabindex="0"><code>https://connectors.flisk.si/mcp</code></pre>
<p class="acts"><a class="btn main" href="https://github.com/flisk-sh/connectors#readme">How to set it up</a><a class="btn" href="https://account.flisk.si">Your connections</a></p>
</div>
<div>
<h2 class="cap">Reads run at once</h2>
<ul class="card">
<li data-can="maps.directions"><div><h3>Get directions</h3><p>Flisk Maps</p></div><span class="tag runs">runs</span></li>
<li data-can="weather.forecast"><div><h3>Read the forecast</h3><p>Weather, from Open-Meteo</p></div><span class="tag runs">runs</span></li>
<li data-can="web-search.search"><div><h3>Search the web</h3><p>Web search</p></div><span class="tag runs">runs</span></li>
<li data-can="link-preview.check"><div><h3>Check how a link looks when shared</h3><p>Link Preview Check</p></div><span class="tag runs">runs</span></li>
</ul>
<h2 class="cap">Writes wait for you</h2>
<ul class="card">
<li data-can="ship.deploy"><div><h3>Put an app online</h3><p>Flisk Ship</p></div><span class="tag waits">waits for your yes</span></li>
<li data-can="github.save_change"><div><h3>Save a change to a repository</h3><p>GitHub</p></div><span class="tag waits">waits for your yes</span></li>
</ul>
</div>
</div></section>
<section><div class="wrap">
<h2>How a write happens</h2>
<ol class="steps">
<li><h3>The agent asks</h3><p>It says what it wants to do. Nothing has happened yet.</p></li>
<li><h3>You read it</h3><p>You see what would change, and where.</p></li>
<li><h3>You decide</h3><p>With your yes it runs. Without it, it does not.</p></li>
</ol>
</div></section>
</main>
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
