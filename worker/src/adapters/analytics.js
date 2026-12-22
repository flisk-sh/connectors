// Flisk Analytics (ADR 0134): the person's own sites. Each call is signed for that person and one action (a JWT, ADR 0129);
// analytics checks that they may sign in there and that the site is theirs. Redirects are refused.
import { newestKey, signServiceJwt } from '../service-jwt.js';

const BASE = 'https://analytics.flisk.si';
const TIMEOUT_MS = 20_000;

// action -> method, path and the arguments that go in the query (the catalog's http must match).
export const ROUTES = {
  list_sites: ['GET', '/api/sites', []],
  site_stats: ['GET', '/api/stats', ['site', 'range']],
  install_snippet: ['GET', '/api/install', ['site']],
  click_heatmap: ['GET', '/api/heatmap', ['site', 'page', 'dev', 'days', 'limit']],
  stuck_visitors: ['GET', '/api/stuck', ['site', 'days']],
  add_site: ['POST', '/api/sites', []],
};

const fail = (status, message) => Object.assign(new Error(message), { status });
const DOMAIN = /^[a-z0-9.-]{1,253}$/i;

function domainOf(input) {
  if (typeof input.domain !== 'string' || !DOMAIN.test(input.domain)) throw fail(400, 'domain must be a domain like flisk.sh');
  return input.domain.toLowerCase();
}

export function approvalSummary(action, args) {
  return action === 'add_site' ? `Add the website ${domainOf(args || {})} to your analytics` : null;
}

export async function call({ action, args, env, fetch, login, githubId }) {
  if (!Object.hasOwn(ROUTES, action)) throw fail(501, 'not wired yet');
  const key = newestKey(env);
  if (!key) throw fail(503, 'analytics is not configured');
  const [method, path, names] = ROUTES[action];
  const input = args && typeof args === 'object' ? args : {};
  const url = new URL(path, BASE);
  for (const name of names) {
    const v = input[name];
    if (v === undefined) continue;
    if (!['string', 'number'].includes(typeof v) || String(v).length > 500) throw fail(400, `${name} is not valid`);
    url.searchParams.set(name, String(v));
  }
  // analytics takes the panels as one comma-separated "parts".
  if (action === 'site_stats' && input.panels !== undefined) {
    if (!Array.isArray(input.panels) || input.panels.some((p) => typeof p !== 'string' || !/^[a-z_]{1,30}$/i.test(p))) throw fail(400, 'panels must be a list of panel names');
    url.searchParams.set('parts', [...input.panels, 'insights'].join(','));
  }
  const body = action === 'add_site' ? JSON.stringify({ domain: domainOf(input) }) : undefined;
  const token = await signServiceJwt({ iss: 'connectors', kid: key.kid, aud: BASE, login, githubId, action, why: 'approved' }, key.privateKey, Date.now() / 1000);

  let res;
  try {
    res = await fetch(url.href, {
      method,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'flisk-connectors', ...(body ? { 'content-type': 'application/json' } : {}) },
      body,
      redirect: 'manual',
    });
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw fail(504, 'analytics did not answer in time');
    throw err;
  }
  if (res.status === 404) throw fail(404, 'that site is not in your list');
  if (res.status === 409) throw fail(403, 'that site belongs to someone else');
  if (res.status === 403) throw fail(403, 'analytics does not let this person in: it is invite only for now');
  if (res.status === 400) throw fail(400, 'analytics refused these arguments');
  if (res.status < 200 || res.status > 299) throw fail(502, `analytics answered ${res.status}`);
  return res.json().catch(() => null);
}
