// gel:no-site-chrome pages for the owner alone; one script of one line, which sends a form on
// The owner makes a GitHub App from any device (ADR 0167). A job in flisk-sh/secrets waits for the App's key; this file shows the
// owner the button and passes GitHub's one-time code to that job, encrypted, so that nothing here can read it back.
//
//   POST /setup/app         job     what to make, and the public key that encrypts the codes
//   GET  /setup/app/job     job     the codes that have arrived; asking also says that the job still waits
//   POST /setup/app/job     job     what became of one App: "saved" or "failed"
//   GET  /setup/app         owner   the page with one button for each App
//   POST /setup/make        owner   the button: checked again, then sent on to GitHub
//   POST /setup/return      person  login's form post: who is this
//   GET  /setup/done        GitHub  the one-time code of a new App
//
// Off unless env.SETUP_OWNERS lists GitHub ids ("123,456"): then none of it exists. Never log an address of /setup/done.
import { b64urlToBytes, bytesToB64url, encodeUtf8 } from './base64url.js';
import { LOGIN_ORIGIN_DEFAULT, issuerOf, whoSignedIn } from './agents.js';
import { JobCheckUnavailable, jobClaims } from './github-job.js';
import { FLISK_SANS_CSP, FLISK_SANS_LINK, NO_STORE, json, readCappedText } from './http.js';
import { cookieValue } from './oauth.js';
import { openAt, sealAt } from './vault.js';

export const BUTTONS_SECONDS = 5 * 3600;
export const CODES_SECONDS = BUTTONS_SECONDS + 15 * 60;
/** The job goes on asking for this long after the last code could arrive. */
const JOB_LONGER_SECONDS = 60;
/** The job asks every ten seconds. Without a button, a press can never make an App whose key nobody takes. */
export const JOB_SILENT_SECONDS = 60;
/** While the job saves a key it may be silent for longer, and the owner must not delete the App then. */
export const JOB_SAVING_SECONDS = 600;
const SIGNED_IN_SECONDS = 3600;
const ORG = 'flisk-sh';

/** The only job that may use this, by the ids that stay when a name is reused. */
const JOB = Object.freeze({
  repository: 'flisk-sh/secrets',
  repository_id: '1485191984',
  repository_owner_id: '278132201',
  ref: 'refs/heads/main',
  ref_type: 'branch',
  event_name: 'workflow_dispatch',
  workflow_ref: 'flisk-sh/secrets/.github/workflows/setup-app.yml@refs/heads/main',
  environment: 'rotation',
  runner_environment: 'github-hosted',
});
const JOB_PAGE = 'https://github.com/flisk-sh/secrets/actions/workflows/setup-app.yml';
const APPS_PAGE = `https://github.com/organizations/${ORG}/settings/apps`;

const owners = (env) => String((env && env.SETUP_OWNERS) || '').split(',').map((s) => s.trim()).filter((s) => /^[1-9]\d{0,15}$/.test(s)).map(Number);
const notFound = () => json(404, { error: 'not_found' });
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const changesOf = (res) => (res && res.meta ? res.meta.changes : 0);

export async function setupRoutes(req, ctx) {
  const { pathname } = new URL(req.url);
  if (!pathname.startsWith('/setup/') || !owners(ctx.env).length) return null;
  const route = `${req.method} ${pathname}`;
  if (route === 'POST /setup/app') return forJob(req, ctx, open);
  if (route === 'GET /setup/app/job') return forJob(req, ctx, codes);
  if (route === 'POST /setup/app/job') return forJob(req, ctx, result);
  if (route === 'GET /setup/app') return ownerPage(req, ctx);
  if (route === 'POST /setup/make') return make(req, ctx);
  if (route === 'POST /setup/return') return signedIn(req, ctx);
  if (route === 'GET /setup/done') return done(req, ctx);
  return null;
}

// --- the job

async function forJob(req, ctx, run) {
  let claims;
  try {
    claims = await jobClaims(req, { deps: ctx.deps, audience: `${issuerOf(req, ctx.env)}/setup/app`, job: JOB });
  } catch (err) {
    if (err instanceof JobCheckUnavailable) return json(503, { error: 'try_again' });
    throw err;
  }
  return claims ? run(req, ctx, `${claims.run_id}-${claims.run_attempt}`) : notFound();
}

async function bodyOf(req) {
  try {
    return JSON.parse(await readCappedText(req, 32768));
  } catch {
    return null;
  }
}

const importKey = (spki) => crypto.subtle.importKey('spki', b64urlToBytes(spki), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
const isText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isRights = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).length > 0
  && Object.entries(v).every(([k, level]) => /^[a-z_]{1,40}$/.test(k) && (level === 'read' || level === 'write'));

async function open(req, ctx, run) {
  const { db, deps, env } = ctx;
  const body = await bodyOf(req);
  const apps = body && Array.isArray(body.apps) ? body.apps : [];
  const good = apps.length > 0 && apps.length <= 5 && new Set(apps.map((a) => a && a.app)).size === apps.length
    && apps.every((a) => a && /^[a-z0-9-]{1,40}$/.test(a.app) && a.manifest && isText(a.manifest.name, 34) && isText(a.manifest.description, 300) && isRights(a.manifest.default_permissions));
  if (!good || !isText(body.public_key, 2000)) return json(400, { error: 'invalid' });
  try {
    await importKey(body.public_key);
  } catch {
    return json(400, { error: 'public_key' });
  }
  const now = deps.now();
  const origin = issuerOf(req, env);
  const answer = (expires) => json(200, { page: `${origin}/setup/app`, expires: expires + JOB_LONGER_SECONDS });
  // The job asks again when our answer was lost. The buttons that the owner may see already must go on working.
  const before = await db.prepare('SELECT expires FROM setup_apps WHERE run = ? AND public_key = ?').bind(run, body.public_key).first();
  if (before) return answer(before.expires);
  await db.batch([
    // One run at a time (the workflow's concurrency group), so an older run is over and nobody can read its codes any more.
    db.prepare('DELETE FROM setup_apps'),
    ...apps.map(({ app, manifest }) => db.prepare('INSERT INTO setup_apps (state, run, app, manifest, public_key, buttons_until, expires, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(bytesToB64url(crypto.getRandomValues(new Uint8Array(32))), run, app, JSON.stringify({ ...manifest, redirect_url: `${origin}/setup/done` }), body.public_key, now + BUTTONS_SECONDS, now + CODES_SECONDS, now)),
  ]);
  return answer(now + CODES_SECONDS);
}

async function codes(req, ctx, run) {
  const { db, deps } = ctx;
  await db.prepare('UPDATE setup_apps SET seen = ? WHERE run = ?').bind(deps.now(), run).run();
  const { results } = await db.prepare('SELECT app, status, code FROM setup_apps WHERE run = ? ORDER BY rowid').bind(run).all();
  // No rows: a newer run took over, or the setting was changed. The job ends.
  return results.length ? json(200, { apps: results }) : notFound();
}

async function result(req, ctx, run) {
  const body = await bodyOf(req);
  if (!body || !isText(body.app, 40) || !['saved', 'failed'].includes(body.status)) return json(400, { error: 'invalid' });
  const res = await ctx.db.prepare('UPDATE setup_apps SET status = ?, code = NULL WHERE run = ? AND app = ?').bind(body.status, run, body.app).run();
  await ctx.db.prepare('UPDATE setup_apps SET seen = ? WHERE run = ?').bind(ctx.deps.now(), run).run();
  return changesOf(res) === 1 ? json(200, { ok: true }) : notFound();
}

// --- the button and GitHub's answer

const toPage = (req, env) => new Response(null, { status: 303, headers: { location: `${issuerOf(req, env)}/setup/app`, 'cache-control': NO_STORE, 'referrer-policy': 'no-referrer' } });

/** A phone can show an old page for hours, so the button is checked again when it is pressed. Then this page sends the
 * manifest on by itself. Not a 307: after it the browser says `Origin: null`, and GitHub may refuse a form from nowhere.
 */
async function make(req, ctx) {
  const now = ctx.deps.now();
  const state = new URL(req.url).searchParams.get('state') || '';
  const row = await ctx.db.prepare("SELECT state, manifest FROM setup_apps WHERE state = ? AND status = 'open' AND buttons_until > ? AND seen > ?").bind(state, now, now - JOB_SILENT_SECONDS).first();
  if (!row) return toPage(req, ctx.env);
  const nonce = bytesToB64url(crypto.getRandomValues(new Uint8Array(16)));
  return page(200, 'Going to GitHub', `<form method="post" action="${APPS_PAGE}/new?state=${row.state}"><input type="hidden" name="manifest" value="${escapeHtml(row.manifest)}"><button>Go on to GitHub</button></form><script nonce="${nonce}">document.forms[0].submit()</script>`, { referrer: 'origin', nonce });
}

/**
 * GitHub sends the owner back with a code that gives the App's key to whoever has it. Only the random `state`, which nobody but
 * the owner's page has seen, decides: a lost cookie must not lose a key. The job checks the App itself before it saves anything.
 */
async function done(req, ctx) {
  const { db, deps, env } = ctx;
  const q = new URL(req.url).searchParams;
  const code = q.get('code') || '';
  if (!/^[\w-]{1,200}$/.test(code)) return toPage(req, env);
  try {
    const row = await db.prepare('SELECT state, app, public_key, status, expires FROM setup_apps WHERE state = ?').bind(q.get('state') || '').first();
    if (!row || (row.status === 'open' && row.expires <= deps.now())) {
      return page(410, 'The key was not saved', `<p>If GitHub has just made an App for you, nothing was waiting for its key any more. <a href="${APPS_PAGE}">Delete that App on GitHub</a>, then <a href="/setup/app">start again</a>.</p>`);
    }
    if (row.status === 'open') {
      const sealed = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, await importKey(row.public_key), encodeUtf8(JSON.stringify({ app: row.app, code })));
      await db.prepare("UPDATE setup_apps SET status = 'received', code = ? WHERE state = ? AND status = 'open'").bind(bytesToB64url(new Uint8Array(sealed)), row.state).run();
    }
  } catch {
    // Not thrown on: a stored error can carry the address, and the address has the code.
    return page(503, 'Not saved yet', '<p>Something went wrong for a moment. The key is not lost: <a href="">try again</a> now.</p>');
  }
  // The address with the code leaves the screen.
  return toPage(req, env);
}

// --- the owner

const COOKIE = '__Host-setup_owner';
const COOKIE_INFO = 'setup-owner';

/** The GitHub id of the owner this browser signed in as, or null. */
async function ownerOf(req, ctx) {
  const raw = cookieValue(req, COOKIE);
  const data = raw ? await openAt(ctx.env, COOKIE_INFO, raw) : null;
  return data && data.e > ctx.deps.now() && owners(ctx.env).includes(data.id) ? data.id : null;
}

async function signedIn(req, ctx) {
  const form = await req.formData().catch(() => null);
  const origin = issuerOf(req, ctx.env);
  const who = await whoSignedIn(ctx, String(form?.get('flisk_token') || ''), origin);
  if (!who) return page(400, 'Flisk could not tell who you are', '<p><a href="/setup/app">Try again</a></p>');
  if (!owners(ctx.env).includes(who.id)) return page(403, 'This page is for the owner of Flisk', `<p>You are signed in as ${escapeHtml(who.login)}.</p>`);
  const sealed = await sealAt(ctx.env, COOKIE_INFO, { id: who.id, e: ctx.deps.now() + SIGNED_IN_SECONDS });
  return new Response(null, {
    status: 303,
    // Lax: GitHub's way back is an ordinary visit, which a Lax cookie comes with.
    headers: { location: `${origin}/setup/app`, 'cache-control': NO_STORE, 'set-cookie': `${COOKIE}=${sealed}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SIGNED_IN_SECONDS}` },
  });
}

async function ownerPage(req, ctx) {
  const { db, deps, env } = ctx;
  if (!(await ownerOf(req, ctx))) {
    const to = new URL('/start', env.LOGIN_ORIGIN || LOGIN_ORIGIN_DEFAULT);
    to.searchParams.set('return', `${issuerOf(req, env)}/setup/return`);
    to.searchParams.set('post', '1');
    return new Response(null, { status: 302, headers: { location: to.href, 'cache-control': NO_STORE } });
  }
  const now = deps.now();
  const { results: rows } = await db.prepare('SELECT * FROM setup_apps WHERE expires > ? ORDER BY rowid').bind(now).all();
  const start = `<p><a href="${JOB_PAGE}">Start the job on GitHub</a> with “Run workflow”. If an older run still waits there, cancel it first. Then open this page again.</p>`;
  if (!rows.length) return page(200, 'No GitHub App is waiting', start);

  const waits = rows.some((r) => r.status === 'open' || r.status === 'received');
  const alive = rows[0].seen > now - JOB_SILENT_SECONDS;
  const canPress = alive && rows[0].buttons_until > now;
  const saving = rows[0].seen > now - JOB_SAVING_SECONDS && rows.some((r) => r.status === 'received');
  const failed = rows.some((r) => r.status === 'failed');
  const title = !waits ? (failed ? 'A key was not saved' : 'Done. The keys are saved') : canPress || saving ? 'Make the GitHub Apps' : 'The job has stopped';
  const intro = waits && canPress ? `<p>Press a button, then “Create GitHub App” on GitHub. You come back here by yourself. The key goes to the job in flisk-sh/secrets. It is never shown.</p>` : '';
  const stopped = failed && !waits ? start : waits && !canPress && !saving ? `<p>Nothing can be made now, so that no key is lost.</p>${start}` : '';
  return page(200, title, intro + rows.map((r) => section(r, { canPress, saving })).join('') + stopped, { refresh: saving ? 5 : waits ? 30 : 0 });
}

const RIGHT_WORDS = { contents: 'code', pull_requests: 'pull requests', issues: 'issues', checks: 'check results', actions: 'workflow runs', metadata: 'names and descriptions' };
function rights(permissions) {
  const list = (level) => Object.keys(permissions).filter((k) => permissions[k] === level).map((k) => RIGHT_WORDS[k] || k).join(', ');
  return [['Can read and change', list('write')], ['Can only read', list('read')]].filter(([, what]) => what).map(([can, what]) => `${can}: ${escapeHtml(what)}.`).join(' ');
}

function section(row, { canPress, saving }) {
  const manifest = JSON.parse(row.manifest);
  const name = escapeHtml(manifest.name);
  const state = {
    open: canPress
      ? `<form method="post" action="/setup/make?state=${row.state}"><button>Make ${name}</button></form>`
      : '<p>Not made.</p>',
    received: saving ? '<p role="status">Made on GitHub. Saving its key…</p>' : `<p>Made on GitHub, but the job did not say if the key is saved. <a href="${JOB_PAGE}">Look at the last run</a>. Only if it did not save the key: <a href="${APPS_PAGE}">delete the App</a> and start again.</p>`,
    saved: '<p>✓ Made, and its key is saved.</p>',
    failed: `<p>Its key was not saved. <a href="${APPS_PAGE}">Delete the App on GitHub</a>.${canPress ? ' Make the other App first, then start the job again for this one.' : ''}</p>`,
  }[row.status];
  return `<section><h2>${name}</h2><p>${escapeHtml(manifest.description)}</p><p>${rights(manifest.default_permissions)}</p>${state}</section>`;
}

const STYLE = `:root{color-scheme:light dark}body{font:400 16px/1.5 'Flisk Sans',system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;background:light-dark(#fff,#111);color:light-dark(#111,#eee)}h1,h2{font-weight:450;letter-spacing:-.016em;line-height:1.2}h2{font-size:1.25rem;margin:0}section{border-top:1px solid light-dark(#ddd,#333);padding:1.25rem 0}a{color:inherit}button{font:inherit;width:100%;min-height:48px;border:0;border-radius:12px;background:light-dark(#111,#eee);color:light-dark(#fff,#111);cursor:pointer}button:focus-visible,a:focus-visible{outline:2px solid;outline-offset:2px}`;

// The page with GitHub's form says `origin`: with no-referrer the browser would send the form as `Origin: null`.
const page = (status, title, html, { refresh = 0, referrer = 'no-referrer', nonce = '' } = {}) =>
  new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>${FLISK_SANS_LINK}<style>${STYLE}</style><body><main><h1>${title}</h1>${html}</main>`, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': NO_STORE, 'referrer-policy': referrer, 'x-robots-tag': 'noindex',
      'content-security-policy': `default-src 'none'; ${FLISK_SANS_CSP};${nonce ? ` script-src 'nonce-${nonce}';` : ''} form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'`,
      ...(refresh ? { refresh: String(refresh) } : {}),
    },
  });
