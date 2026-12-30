// Which Flisk services may read here for a person with a signed token (ADR 0129, 0170). account's own calls are in person-data.js.
// A change here changes who can see what a person's agents did: keep the list to what the caller shows.
// The public keys are Worker secrets that flisk-sh/secrets sets (FS1_PUB_<CALLER>_<time>). A caller without one is refused.
import { listAgents, listWaiting } from './agents-api.js';
import { analyticsTag, gelChecks } from './platform-changes.js';
import { json } from './http.js';
import { titleOf } from './person.js';
import { callersWithKeys, ServiceJwtError, serviceJwtOf, verifyServiceJwt } from './service-jwt.js';

// platform.flisk.si shows a person their own agents, and reads and nothing else there: approving, refusing, adding a connector and
// disconnecting stay on account.flisk.si. Its only changes are pull requests with the Analytics tag or GEL, after a press (ADR 0177).
export const CALLERS = { platform: { actions: ['agent_list', 'analytics_tag_add', 'gel_add'], why: ['person'] } };
export const AGENTS_PATH = '/service/agents';
export const TAG_PATH = '/service/analytics-tag';
export const GEL_ADD_PATH = '/service/gel';
const CHANGES = { [TAG_PATH]: analyticsTag, [GEL_ADD_PATH]: gelChecks };
const ROUTES = { [AGENTS_PATH]: { method: 'GET', action: 'agent_list' }, [TAG_PATH]: { method: 'POST', action: 'analytics_tag_add' }, [GEL_ADD_PATH]: { method: 'POST', action: 'gel_add' } };

/** The routes above, or null for every other path. */
export async function serviceRoutes(req, ctx) {
  const { env, deps } = ctx;
  const url = new URL(req.url);
  const route = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
  if (!route) return null;
  if (req.method !== route.method) return json(405, { error: 'method' });
  let person;
  try {
    person = await verifyServiceJwt(serviceJwtOf(req), { callers: callersWithKeys(CALLERS, env ?? {}), aud: env?.PUBLIC_ORIGIN || url.origin, action: route.action, now: deps.now() });
  } catch (err) {
    if (!(err instanceof ServiceJwtError)) throw err;
    console.warn(JSON.stringify({ service_refused: err.reason }));
    return json(401, { error: 'unauthorized' });
  }
  // A GitHub name can pass to someone else, so a token without the id reads nothing.
  if (!person.githubId) return json(401, { error: 'unauthorized' });
  console.log(JSON.stringify({ service: person.iss, action: person.action, why: person.why, jti: person.jti }));
  if (Object.hasOwn(CHANGES, url.pathname)) return CHANGES[url.pathname](req, ctx, person);
  const [{ agents }, { waiting }] = await Promise.all([listAgents(ctx, person), listWaiting(ctx, person)].map(async (res) => (await res).json()));
  return json(200, {
    // The ids stay here: they are only good for a change, and this caller makes none. "analytics:others" is a tick inside a connector.
    agents: agents.map(({ name, connectors, created, last_used, calls_today, recent }) => ({
      name, connectors: connectors.filter((c) => !c.includes(':')).map(titleOf), created, last_used, calls_today,
      // "-" is a call to the gateway itself, such as listing the connections. An agent can also send a made-up name.
      recent: recent.map(({ at, connector, action, code }) => ({ at, connector: connector === '-' ? null : titleOf(connector), action, code })),
    })),
    waiting: waiting.map(({ connector, summary, created, expires }) => ({ connector: titleOf(connector), summary, created, expires })),
  });
}
