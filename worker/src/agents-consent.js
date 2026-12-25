// gel:no-site-chrome a consent screen runs no scripts
// The consent page of ADR 0128. login.flisk.si says who the person is; this page, ours, asks what the agent may use.
//
//   consent(...)        called by POST /agent/return: shows the page. The pending request and who the person is move into
//                       a sealed cookie that is SameSite=Strict, so only a form posted from this very page carries it.
//   consentSubmit(...)  POST /agent/consent: Allow with the ticked connectors (at least one), or Cancel.
//
// Nothing is ticked in advance. A connector added to Flisk later is not in an old connection: the ticks are stored by name.

import { timingSafeEqual } from './app-token.js';
import { encodeUtf8 } from './base64url.js';
import { FLISK_SANS_CSP, FLISK_SANS_LINK, NO_STORE } from './http.js';
import { connectorEnabled, platformConfigured, publicCapabilities } from './catalog.js';
import { FLISK_AI, aiReady } from './agents-ai.js';
import { OWN_COMPUTER, STATE_SECONDS, clientNameFor, issueCode, matchCode, openClientFor, pendingRequest } from './agents.js';
import { sealAt } from './vault.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const consentCookie = (value, age) => `__Host-agent_state=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${age}`;
const HEAD = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': NO_STORE,
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
  // No form-action: after Allow we redirect to the agent, and a browser that applies form-action to redirects would block it.
  'content-security-policy': `default-src 'none'; ${FLISK_SANS_CSP}; base-uri 'none'; frame-ancestors 'none'`,
};

/** The connectors a person may tick, from the catalog: enabled, configured and with something an agent may call. */
export function offered(ctx) {
  const out = [];
  for (const name of ctx.catalog.names()) {
    const desc = ctx.catalog.get(name);
    if (!connectorEnabled(desc, ctx.env) || !platformConfigured(desc, ctx.env)) continue;
    if (!publicCapabilities(desc).some((c) => c.returnsSecret !== true)) continue;
    // Actions marked othersData have their own box, never ticked by ticking the connector (ADR 0134).
    const separate = publicCapabilities(desc).filter((c) => c.othersData === true).map((c) => c.title);
    out.push({ name, title: desc.title || desc.service || name, othersData: typeof desc.othersData === 'string' ? desc.othersData : null, separate });
  }
  return out;
}

/**
 * What this request may offer: everything, or only the connectors the app asked for (ADR 0153). Flisk AI (ADR 0157) hands a key to
 * the app, so it is offered only when asked for by name, and only to an app on the person's own computer.
 */
const offeredFor = (ctx, pending) => {
  const list = offered(ctx).filter((c) => !Array.isArray(pending.only) || pending.only.includes(c.name));
  if (!pending.only?.includes(FLISK_AI) || clientNameFor(pending.redirect) !== OWN_COMPUTER || !aiReady(ctx.env)) return list;
  return [{ name: FLISK_AI, title: 'Flisk AI', about: 'The app gets its own key and uses Flisk AI as you, inside your limits. Disconnecting it at account.flisk.si ends the key.', othersData: null, separate: [] }, ...list];
};

// `code` is set only for an app on the person's own computer.
function pageHtml({ who, client, nonce, list, problem, code }) {
  const rows = list
    .map(
      (c) =>
        `<label style="display:block;margin:.6rem 0"><input type="checkbox" name="c" value="${esc(c.name)}"> <b>${esc(c.title)}</b>${c.about ? `<br><small>${esc(c.about)}</small>` : ''}${c.othersData ? `<br><small style="color:#8a4b00">${esc(c.othersData)}</small>` : ''}</label>${c.separate.length ? `<label style="display:block;margin:-.3rem 0 .6rem 1.6rem"><input type="checkbox" name="o" value="${esc(c.name)}"> Also: ${esc(c.separate.join(', '))}</label>` : ''}`,
    )
    .join('');
  // Flisk AI is not a connector: nothing is read for the app, and no change waits.
  const onlyAi = list.every((c) => c.name === FLISK_AI);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Connect ${esc(client.name)} to Flisk</title>
${FLISK_SANS_LINK}
<body style="font:400 16px/1.45 'Flisk Sans',system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem">
<h1 style="font-size:1.4rem;font-weight:450;letter-spacing:-.016em">${esc(client.name)} wants to use Flisk for you</h1>
<p>Signed in as <b>${esc(who.login)}</b> by login.flisk.si.</p>
${code ? `<p>If the app showed a code, it must be <b style="font-size:1.2rem;letter-spacing:.06em">${esc(code)}</b>. If it is another one, press Cancel.</p>` : ''}
${problem ? `<p role="alert" style="color:#b00020"><b>${esc(problem)}</b></p>` : ''}
<form method="post" action="/agent/consent"><input type="hidden" name="nonce" value="${esc(nonce)}">
<p><b>${onlyAi ? 'What may it use?' : 'Which connectors may it use?'}</b> Nothing is ticked: you choose.</p>${rows}
${onlyAi ? '<p>You can disconnect it at account.flisk.si at any time.</p>' : `<p>${code ? 'The answers from the connectors you tick go to that app. If it is an AI agent, the company that runs it gets them too.' : `The answers from the connectors you tick go to the company that runs ${esc(client.name)}, and its AI model reads them.`}</p>
<p>It reads at once. A change waits until you approve it at account.flisk.si. You can see what it did and disconnect it there.</p>`}
<button name="decision" value="allow" style="font:inherit;padding:.5rem 1rem">Allow</button>
<button name="decision" value="deny" style="font:inherit;padding:.5rem 1rem">Cancel</button></form></body>`;
}

/** Shows the page. `problem` is a sentence for the person, for example when nothing was ticked. */
export async function consent(req, ctx, { who, client, pending }, problem = '') {
  const list = offeredFor(ctx, pending);
  // Nothing to tick would leave the app waiting for an answer that cannot come, so it is told.
  if (list.length === 0 && Array.isArray(pending.only)) return backWithError(pending, 'invalid_scope');
  const nonce = crypto.randomUUID();
  const code = client.name === OWN_COMPUTER ? await matchCode(pending.challenge) : null;
  const sealed = await sealAt(ctx.env, 'agent-state', { ...pending, who, nonce, e: ctx.deps.now() + STATE_SECONDS });
  return new Response(pageHtml({ who, client, nonce, list, problem, code }), {
    status: problem ? 400 : 200,
    headers: { ...HEAD, 'set-cookie': consentCookie(sealed, STATE_SECONDS) },
  });
}

const gone = () =>
  new Response('<!doctype html><meta charset="utf-8"><title>Cannot connect</title>' + FLISK_SANS_LINK + '<body style="font:400 16px \'Flisk Sans\',system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem"><p>This took too long or was not started here. Start again from the agent.', { status: 400, headers: HEAD });

/** Ends the request without a connection: the app gets the error, and the pending cookie goes. */
function backWithError(pending, error) {
  const to = new URL(pending.redirect);
  to.searchParams.set('error', error);
  if (pending.state) to.searchParams.set('state', pending.state);
  return new Response(null, { status: 302, headers: { location: to.href, 'cache-control': NO_STORE, 'set-cookie': consentCookie('', 0) } });
}

// POST /agent/consent
export async function consentSubmit(req, ctx) {
  const pending = await pendingRequest(req, ctx);
  const form = await req.formData().catch(() => null);
  if (!pending || !pending.who || !pending.nonce || !form) return gone();
  if (!timingSafeEqual(encodeUtf8(String(form.get('nonce') || '')), encodeUtf8(pending.nonce))) return gone();
  const client = await openClientFor(ctx.env, pending.client_id, pending.redirect);
  if (!client) return gone();

  if (form.get('decision') !== 'allow') return backWithError(pending, 'access_denied');
  // Only names the page offered: a hand-made form cannot add a connector, and the page's own list is the only way in.
  const ticked = new Set(form.getAll('c').map(String));
  const list = offeredFor(ctx, pending);
  const connectors = list.map((c) => c.name).filter((n) => ticked.has(n));
  if (connectors.length === 0) return consent(req, ctx, { who: pending.who, client, pending: stripped(pending) }, list.every((c) => c.name === FLISK_AI) ? 'Tick Flisk AI, or cancel.' : 'Tick at least one connector, or cancel.');
  // The second box counts only for a connector that is ticked and offers it.
  const also = new Set(form.getAll('o').map(String));
  const others = list.filter((c) => c.separate.length && also.has(c.name) && connectors.includes(c.name)).map((c) => othersTick(c.name));
  return issueCode(ctx, { who: pending.who, pending, client, connectors: [...connectors, ...others] });
}

// How the second tick is kept on the connection, next to the connector names (a name cannot hold a colon).
export const othersTick = (connector) => `${connector}:others`;

const stripped = ({ who, nonce, ...rest }) => rest;
