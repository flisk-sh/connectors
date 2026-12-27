// What account.flisk.si needs from connectors for outside agents (ADR 0128). Server to server with an fa1 token, like the rest of /api/.
//
//   GET  /api/pending           approve   the changes waiting for this person from an outside agent (not older than 10 minutes)
//   GET  /api/agents            read      the agents this person signed in: name, connectors, last use, calls today, recent calls
//   POST /api/agents/disconnect manage    {id} one agent, or {all: true} every agent of this person
//   GET  /api/agents/connectors read     ?agent=&connector=  what the page "Let Claude also use Ship?" shows (ADR 0165)
//   POST /api/agents/connectors manage   {id, add, others} or {id, remove}  one connector more or less for one agent
//
// Disconnecting ends the connection at once: its access and refresh tokens are deleted.

import { json } from './http.js';
import { OWN_COMPUTER, endConnection } from './agents.js';
import { FLISK_AI } from './agents-ai.js';
import { offered, othersTick } from './agents-consent.js';

const DAY = 86400;
const PENDING_TTL = 600;
// A service token names the GitHub id (src/service-callers.js), an app token only the login.
const ownerOf = (claims) => (claims.githubId ? 'github_id = ?' : 'login = ?');

export async function listWaiting(ctx, claims) {
  const now = ctx.deps.now();
  const { results } = await ctx.db
    .prepare(`SELECT id, connector, action, summary, created FROM pending WHERE ${ownerOf(claims)} AND app = 'agent' AND status = 'waiting' AND created > ? ORDER BY created DESC LIMIT 50`)
    .bind(claims.githubId ?? claims.login, now - PENDING_TTL)
    .all();
  return json(200, { waiting: (results || []).map((r) => ({ ...r, expires: r.created + PENDING_TTL })) });
}

export async function listAgents(ctx, claims) {
  const now = ctx.deps.now();
  const { results } = await ctx.db
    .prepare(`SELECT id, client_name, connectors, created, last_used FROM agent_connections WHERE ${ownerOf(claims)} AND revoked_at IS NULL ORDER BY created DESC LIMIT 50`)
    .bind(claims.githubId ?? claims.login)
    .all();
  const agents = [];
  for (const c of results || []) {
    const today = await ctx.db.prepare('SELECT count(*) AS n FROM agent_calls WHERE conn_id = ? AND at >= ?').bind(c.id, now - (now % DAY)).first();
    const recent = await ctx.db.prepare('SELECT at, connector, action, code FROM agent_calls WHERE conn_id = ? ORDER BY at DESC LIMIT 20').bind(c.id).all();
    agents.push({ id: c.id, name: c.client_name, connectors: JSON.parse(c.connectors), created: c.created, last_used: c.last_used, calls_today: today ? today.n : 0, recent: recent.results || [] });
  }
  return json(200, { agents });
}

export async function disconnectAgents(req, ctx, claims) {
  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'json' });
  }
  const now = ctx.deps.now();
  let ids;
  if (body && body.all === true) {
    ids = ((await ctx.db.prepare('SELECT id FROM agent_connections WHERE login = ? AND revoked_at IS NULL').bind(claims.login).all()).results || []).map((r) => r.id);
  } else if (body && typeof body.id === 'string') {
    // Only this person's own connection.
    const row = await ctx.db.prepare('SELECT id FROM agent_connections WHERE id = ? AND login = ? AND revoked_at IS NULL').bind(body.id, claims.login).first();
    ids = row ? [row.id] : [];
  } else {
    return json(400, { error: 'id_or_all' });
  }
  for (const id of ids) await endConnection(ctx, id, now);
  return json(200, { disconnected: ids.length });
}

// Only this person's own connection that has not ended.
const ownConnection = (ctx, claims, id) =>
  ctx.db.prepare('SELECT id, client_name, connectors, created FROM agent_connections WHERE id = ? AND login = ? AND revoked_at IS NULL').bind(id, claims.login).first();
const notFound = () => json(404, { error: 'not_found' });

/**
 * What the person is asked: the agent, the connector, and what the agent has already. One answer for somebody else's connection, an
 * ended one and a connector that nobody can tick, so a link says nothing about other people. Flisk AI (ADR 0157) is not in `offered`.
 */
export async function agentConnector(url, ctx, claims) {
  const row = await ownConnection(ctx, claims, url.searchParams.get('agent') || '');
  const c = offered(ctx).find((x) => x.name === url.searchParams.get('connector'));
  if (!row || !c) return notFound();
  const about = ctx.catalog.get(c.name).about;
  return json(200, {
    agent: { id: row.id, name: row.client_name, connectors: JSON.parse(row.connectors), created: row.created, local: row.client_name === OWN_COMPUTER },
    connector: { name: c.name, title: c.title, about: typeof about === 'string' ? about : null, others_data: c.othersData, others: c.separate },
  });
}

/** One connector more or less. The gateway reads the list on every call, so it counts at once, also in an open conversation. */
export async function changeAgentConnectors(req, ctx, claims) {
  const body = await req.json().catch(() => null);
  const { id, add, remove, others } = body && typeof body === 'object' ? body : {};
  if (typeof id !== 'string' || (typeof add === 'string') === (typeof remove === 'string')) return json(400, { error: 'id_and_add_or_remove' });
  const row = await ownConnection(ctx, claims, id);
  if (!row) return notFound();
  const had = JSON.parse(row.connectors);
  let next;
  if (typeof add === 'string') {
    // The same list as on the consent page: a connector that is switched off, or unknown, cannot be added by hand either.
    const c = offered(ctx).find((x) => x.name === add);
    if (!c) return notFound();
    // Other people's data is its own yes (ADR 0134).
    next = [...new Set([...had, add, ...(others === true && c.separate.length ? [othersTick(add)] : [])])];
  } else {
    // Flisk AI is a key the app holds. Only ending the connection revokes it.
    if (remove === FLISK_AI) return json(409, { error: 'disconnect_instead' });
    next = had.filter((n) => n !== remove && n !== othersTick(remove));
    if (!next.some((n) => !n.includes(':'))) return json(409, { error: 'last_connector' });
  }
  // Two changes at once: the second one sees that the list is not the one it read.
  const done = await ctx.db.prepare('UPDATE agent_connections SET connectors = ? WHERE id = ? AND revoked_at IS NULL AND connectors = ?').bind(JSON.stringify(next), id, row.connectors).run();
  if (done.meta.changes !== 1) return json(409, { error: 'changed_meanwhile' });
  return json(200, { connectors: next });
}
