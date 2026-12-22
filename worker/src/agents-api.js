// What account.flisk.si needs from connectors for outside agents (ADR 0128). Server to server with an fa1 token, like the rest of /api/.
//
//   GET  /api/pending           approve   the changes waiting for this person from an outside agent (not older than 10 minutes)
//   GET  /api/agents            read      the agents this person signed in: name, connectors, last use, calls today, recent calls
//   POST /api/agents/disconnect manage    {id} one agent, or {all: true} every agent of this person
//
// Disconnecting ends the connection at once: its access and refresh tokens are deleted.

import { json } from './http.js';
import { endConnection } from './agents.js';

const DAY = 86400;
const PENDING_TTL = 600;

export async function listWaiting(ctx, claims) {
  const now = ctx.deps.now();
  const { results } = await ctx.db
    .prepare("SELECT id, connector, action, summary, created FROM pending WHERE login = ? AND app = 'agent' AND status = 'waiting' AND created > ? ORDER BY created DESC LIMIT 50")
    .bind(claims.login, now - PENDING_TTL)
    .all();
  return json(200, { waiting: (results || []).map((r) => ({ ...r, expires: r.created + PENDING_TTL })) });
}

export async function listAgents(ctx, claims) {
  const now = ctx.deps.now();
  const { results } = await ctx.db
    .prepare('SELECT id, client_name, connectors, created, last_used FROM agent_connections WHERE login = ? AND revoked_at IS NULL ORDER BY created DESC LIMIT 50')
    .bind(claims.login)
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
  for (const id of ids) await endConnection(ctx.db, id, now);
  return json(200, { disconnected: ids.length });
}
