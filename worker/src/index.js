// connectors.flisk.si: one Worker that owns every connector.
// Apps (chat, build, code, account) call it server to server with "Authorization: App <fa1 token>".
// Routes:
//   GET  /api/connections                    read        list connectors with this user's status
//   POST /api/call                           any scope   run an action (read now; write/spend -> 202 pending)
//   POST /api/pending/<id>/approve           approve     run a pending call once
//   POST /api/pending/<id>/refuse            approve     say no to a pending call: it never runs (ADR 0156)
//   GET  /agent/pending/<id>                 agent       what happened to a change this person's agent asked for (ADR 0154)
//   POST /api/revoke-all                     manage      revoke every grant of this user
//   POST /api/revoke                         manage      revoke one connector's grant: {connector}, or {connector, only: 'app'} at a sign-out
//   POST /mcp                                read        JSON-RPC MCP server (list_connections, describe, call, request_status);
//                                            GEL's probe key may list the tools here, never call one (src/probe-key.js)
//   POST /connect/<name>/start               form t (manage) + return: top-level navigation to the provider (oauth),
//                                            or to login.flisk.si for a login-brokered user-key connector (ADR 0106)
//   POST /connect/<name>/done?s=<state>      login's form post with the grant of a login-brokered connector
//   GET  /oauth/<name>/callback              provider return: stores the grant, 303 to return
//   GET  /oauth/<name>-client.json           public OAuth client metadata
//   GET  /embed                              "My connections" widget page (iframe, no cookies)
//   POST /embed/api/connections              widget's list call; fa1 token in the JSON body, Origin must be this site
//   GET|DELETE /person-data                  service JWT of account: a person's own data (ADR 0136, src/person.js)
//   GET  /ethics/rules.json                  public: the list of the ethics gate (ADR 0174, src/landing.js)
//   GET  /fs1/check                          where flisk-sh/secrets tests a new key of account or platform
//   GET  /service/agents                     service JWT of platform: a person's agents and waiting changes, read only (ADR 0170)
//   POST /service/analytics-tag, /service/gel service JWT of platform: a pull request with our tag or our checks (ADR 0177)
//   POST|GET|DELETE /api/mailbox...          a mailbox for one task (ADR 0147, src/mailbox.js); off unless MAILBOX_ENABLED=1
//   /setup/...                                the owner makes a GitHub App (ADR 0167, src/setup-app.js); off unless SETUP_OWNERS is set
//   POST /webhooks/github-app                GitHub App webhook (off unless GITHUB_APP_ENABLED=1); signed, then the github-app adapter

import { CATALOG } from './catalog.generated.js';
import { createCatalog } from './catalog.js';
import { listConnections } from './connections.js';
import { VaultUnavailable, closeTo, revokeAll, revokeOne, vaultKey } from './vault.js';
import { appSecrets, authenticate, isBrowserCall, json, readJsonBody } from './http.js';
import { approvePending, handleMcp, pendingOutcome, refusePending, runCall } from './gateway.js';
import { endGithubOf, startGithubCleanup } from './github-access.js';
import { callback, clientDocument, startConnect } from './oauth.js';
import { embedConnections, embedResponse } from './embed.js';
import { githubAppWebhook } from './webhooks.js';
import { isLoginBrokered, loginConnectDone, startLoginConnect } from './login-connect.js';
import { startAiKeyCleanup } from './agents-ai.js';
import { startFleetCleanup } from './fleet-cleanup.js';
import { startGithubIdFill } from './github-id.js';
import { PROBE_CLAIMS, isProbeKey } from './probe-key.js';
import { agentsOn, authenticateAgent, authorize, discovery, issuerOf, loginReturn, register, revoke as agentRevoke, token as agentToken } from './agents.js';
import { consent, consentSubmit } from './agents-consent.js';
import { agentConnector, changeAgentConnectors, disconnectAgents, listAgents, listWaiting } from './agents-api.js';
import { agentUses, endConnection } from './agents.js';
import { landing, notFound } from './landing.js';
import { personRoutes } from './person.js';
import { serviceRoutes } from './service-callers.js';
import { setupRoutes } from './setup-app.js';
import { mailboxRoutes, receiveMail, startMailCleanup } from './mailbox.js';

export { json, appSecrets };

let defaultCatalog;
export function defaultDeps() {
  defaultCatalog ||= createCatalog(CATALOG);
  return { fetch: (...args) => fetch(...args), now: () => Math.floor(Date.now() / 1000), catalog: defaultCatalog };
}

const methodNotAllowed = () => json(405, { error: 'method' });

export async function handle(req, env, deps = {}) {
  const d = { ...defaultDeps(), ...deps };
  const url = new URL(req.url);
  const { pathname } = url;
  if (isBrowserCall(req, pathname)) return json(403, { error: 'browser_refused' });
  const home = landing(req, pathname);
  if (home) return home;

  const ctx = { env, db: env && env.DB, deps: d, catalog: d.catalog, ip: req.headers.get('cf-connecting-ip') };
  try {
    // A person downloads or deletes their data on account.flisk.si (ADR 0136).
    const person = await personRoutes(req, ctx);
    if (person) return person;

    // Platform shows a person the agents they signed in (ADR 0170).
    const service = await serviceRoutes(req, ctx);
    if (service) return service;

    // A mailbox for one task of one signed-in person (ADR 0147). Off: null, so the path is a 404 like any other.
    const mailbox = await mailboxRoutes(req, ctx);
    if (mailbox) return mailbox;

    // The owner makes a GitHub App from any device (ADR 0167). Off: null, as above.
    const setup = await setupRoutes(req, ctx);
    if (setup) return setup;

    if (pathname === '/api/connections') {
      if (req.method !== 'GET') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'read');
      if (auth.response) return auth.response;
      vaultKey(env);
      return json(200, { connections: await listConnections(ctx.db, auth.claims.login, d.catalog, { anon: auth.claims.anon, env, app: auth.claims.app }) });
    }

    if (pathname === '/api/call') {
      if (req.method !== 'POST') return methodNotAllowed();
      const auth = await authenticate(req, env, d);
      if (auth.response) return auth.response;
      const read = await readJsonBody(req);
      if (read.tooLarge) return json(413, { error: 'too_large' });
      if (read.invalid) return json(400, { error: 'json' });
      const body = read.body;
      if (!body || typeof body !== 'object' || typeof body.connector !== 'string' || typeof body.action !== 'string') {
        return json(400, { error: 'connector_and_action' });
      }
      let out;
      try {
        out = await runCall(ctx, auth.claims, body.connector, body.action, body.args);
      } catch (err) {
        if (err instanceof VaultUnavailable) throw err;
        // An unexpected throw answers JSON (no-store), not the runtime's bare 500.
        return json(500, { error: 'internal' });
      }
      const res = json(out.status, out.body);
      for (const [k, v] of Object.entries(out.headers || {})) res.headers.set(k, v);
      return res;
    }

    // For account.flisk.si (ADR 0128). They work whatever the flag says: a person can always see and end what exists.
    if (pathname === '/api/pending') {
      if (req.method !== 'GET') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'approve');
      if (auth.response) return auth.response;
      return listWaiting(ctx, auth.claims);
    }
    if (pathname === '/api/agents') {
      if (req.method !== 'GET') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'read');
      if (auth.response) return auth.response;
      return listAgents(ctx, auth.claims);
    }
    if (pathname === '/api/agents/connectors') {
      if (req.method !== 'GET' && req.method !== 'POST') return methodNotAllowed();
      const auth = await authenticate(req, env, d, req.method === 'GET' ? 'read' : 'manage');
      if (auth.response) return auth.response;
      // Rights of agents belong to the person's account page. No other app shows or changes them (ADR 0165).
      if (auth.claims.app !== 'account') return json(403, { error: 'account_only' });
      return req.method === 'GET' ? agentConnector(url, ctx, auth.claims) : changeAgentConnectors(req, ctx, auth.claims);
    }
    if (pathname === '/api/agents/disconnect') {
      if (req.method !== 'POST') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'manage');
      if (auth.response) return auth.response;
      return disconnectAgents(req, ctx, auth.claims);
    }

    const answered = pathname.match(/^\/api\/pending\/([A-Za-z0-9_-]{1,64})\/(approve|refuse)$/);
    if (answered) {
      if (req.method !== 'POST') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'approve');
      if (auth.response) return auth.response;
      const out = await (answered[2] === 'refuse' ? refusePending : approvePending)(ctx, auth.claims, answered[1]);
      return json(out.status, out.body);
    }

    if (pathname === '/api/revoke-all') {
      if (req.method !== 'POST') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'manage');
      if (auth.response) return auth.response;
      vaultKey(env);
      // "Disconnect all" on account includes outside agents (ADR 0128). A site's sign-out never ends them (it no longer calls
      // this at all; chat stopped), and no other app's call may either: only the person's own page ends an agent.
      const agents = auth.claims.app === 'account'
        ? ((await ctx.db.prepare('SELECT id FROM agent_connections WHERE login = ? AND revoked_at IS NULL').bind(auth.claims.login).all()).results || [])
        : [];
      for (const a of agents) await endConnection(ctx, a.id, d.now());
      await endGithubOf(ctx, auth.claims.login);
      return json(200, { revoked: (await revokeAll(ctx.db, auth.claims.login, d.now())) + agents.length });
    }

    if (pathname === '/api/revoke') {
      if (req.method !== 'POST') return methodNotAllowed();
      const auth = await authenticate(req, env, d, 'manage');
      if (auth.response) return auth.response;
      let body;
      try {
        body = await req.json();
      } catch {
        return json(400, { error: 'json' });
      }
      const name = body && typeof body.connector === 'string' ? body.connector : '';
      if (!d.catalog.get(name)) return json(404, { error: 'unknown_connector' });
      vaultKey(env);
      // {only: "app"}: for the app that asks, as at its sign-out. While an outside agent uses the connection too, it goes on for that agent.
      if (body.only !== undefined && body.only !== 'app') return json(400, { error: 'only' });
      if (body.only === 'app' && (await agentUses(ctx, auth.claims.login, name))) {
        await closeTo(ctx.db, auth.claims.login, name, auth.claims.app, d.now());
        return json(200, { revoked: 0, closed: true });
      }
      if (name === 'github') await endGithubOf(ctx, auth.claims.login);
      return json(200, { revoked: await revokeOne(ctx.db, auth.claims.login, name, d.now()) });
    }

    // Outside agents (ADR 0128): off unless AGENTS_ENABLED is "1", and then these paths exist and /mcp also takes a Bearer token.
    if (agentsOn(env)) {
      const out = await agentRoutes(req, ctx, pathname);
      if (out) return out;
    }

    if (pathname === '/mcp') {
      if (req.method !== 'POST') return methodNotAllowed();
      if (await isProbeKey(env, req)) return handleMcp(req, ctx, PROBE_CLAIMS);
      if (agentsOn(env) && (req.headers.get('Authorization') || '').startsWith('Bearer ')) {
        const claims = await authenticateAgent(ctx, req.headers.get('Authorization'));
        if (!claims) return signInNeeded(req, env, 'invalid_token');
        vaultKey(env);
        return handleMcp(req, ctx, claims);
      }
      const auth = await authenticate(req, env, d, 'read');
      if (auth.response) return agentsOn(env) && auth.response.status === 401 ? signInNeeded(req, env) : auth.response;
      vaultKey(env);
      return handleMcp(req, ctx, auth.claims);
    }

    const start = pathname.match(/^\/connect\/([a-z0-9-]+)\/start$/);
    if (start) {
      if (req.method !== 'POST') return methodNotAllowed();
      const desc = d.catalog.get(start[1]);
      if (desc && isLoginBrokered(desc)) {
        vaultKey(env);
        return startLoginConnect(req, ctx, desc);
      }
      const oauth = connectorOf(d.catalog, start[1]);
      if (!oauth) return json(404, { error: 'not_found' });
      vaultKey(env);
      return startConnect(req, ctx, oauth);
    }

    const done = pathname.match(/^\/connect\/([a-z0-9-]+)\/done$/);
    if (done) {
      if (req.method !== 'POST') return methodNotAllowed();
      const desc = d.catalog.get(done[1]);
      if (!desc || !isLoginBrokered(desc)) return json(404, { error: 'not_found' });
      vaultKey(env);
      return loginConnectDone(req, ctx, desc);
    }

    const back = pathname.match(/^\/oauth\/([a-z0-9-]+)\/callback$/);
    if (back) {
      if (req.method !== 'GET') return methodNotAllowed();
      const desc = connectorOf(d.catalog, back[1]);
      if (!desc) return json(404, { error: 'not_found' });
      vaultKey(env);
      return callback(req, ctx, desc);
    }

    if (pathname === '/webhooks/github-app') return githubAppWebhook(req, ctx);

    if (pathname === '/embed') return embedResponse(req);

    if (pathname === '/embed/api/connections') return embedConnections(req, env, d);

    const client = pathname.match(/^\/oauth\/([a-z0-9-]+)-client\.json$/);
    if (client) {
      if (req.method !== 'GET') return methodNotAllowed();
      const desc = connectorOf(d.catalog, client[1]);
      // A registered app has no such document: the provider knows it already.
      if (!desc || desc.oauth.app) return json(404, { error: 'not_found' });
      return json(200, clientDocument(desc));
    }
  } catch (err) {
    if (err instanceof VaultUnavailable) return json(503, { error: 'vault_unavailable' });
    throw err;
  }

  return notFound(req, pathname);
}

// 401 for /mcp with the pointer an agent follows to sign in (RFC 9728).
function signInNeeded(req, env, error) {
  const res = json(401, { error: error || 'unauthorized' });
  res.headers.set('www-authenticate', `Bearer resource_metadata="${issuerOf(req, env)}/.well-known/oauth-protected-resource"${error ? `, error="${error}"` : ''}`);
  return res;
}

async function agentRoutes(req, ctx, pathname) {
  const get = req.method === 'GET';
  if (get && (pathname === '/.well-known/oauth-authorization-server' || pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/mcp')) return discovery(req, ctx.env);
  if (!pathname.startsWith('/agent/')) return null;
  const only = (method, run) => (req.method === method ? run() : methodNotAllowed());
  if (pathname === '/agent/register') return only('POST', () => register(req, ctx));
  if (pathname === '/agent/authorize') { vaultKey(ctx.env); return only('GET', () => authorize(req, ctx)); }
  if (pathname === '/agent/return') { vaultKey(ctx.env); return only('POST', () => loginReturn(req, ctx, consent)); }
  if (pathname === '/agent/consent') { vaultKey(ctx.env); return only('POST', () => consentSubmit(req, ctx)); }
  if (pathname === '/agent/token') return only('POST', () => agentToken(req, ctx));
  if (pathname === '/agent/revoke') return only('POST', () => agentRevoke(req, ctx));
  const asked = pathname.match(/^\/agent\/pending\/([A-Za-z0-9_-]{1,64})$/);
  if (asked) return only('GET', async () => {
    const claims = await authenticateAgent(ctx, req.headers.get('Authorization'));
    if (!claims) return signInNeeded(req, ctx.env, 'invalid_token');
    const out = await pendingOutcome(ctx, claims, asked[1]);
    return json(out.status, out.body);
  });
  return null;
}

// An OAuth connector (kind oauth with its oauth block), or null.
function connectorOf(catalog, name) {
  const desc = catalog.get(name);
  return desc && desc.kind === 'oauth' && desc.oauth ? desc : null;
}

export default {
  fetch(req, env, ctx) {
    const deps = defaultDeps();
    // The hourly fleet cleanup (ADR 0110, step 2). Off unless FLEET_CLEANUP_ENABLED is exactly "1".
    startFleetCleanup(env, ctx, deps.fetch);
    startAiKeyCleanup(env, ctx, deps.fetch);
    // GitHub ids for rows that have only a login (ADR 0136).
    startGithubIdFill(env, ctx, deps.fetch);
    startMailCleanup(env, ctx, deps.now());
    startGithubCleanup(env, ctx, deps);
    return handle(req, env, deps);
  },
  // Mail for mail.flisk.si (ADR 0147). Receive only: it never sends, replies or forwards. Off unless MAILBOX_ENABLED is "1".
  async email(message, env, ctx) {
    const deps = defaultDeps();
    startMailCleanup(env, ctx, deps.now());
    await receiveMail(message, env, deps);
  },
};
