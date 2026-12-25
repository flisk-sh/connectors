// Flisk AI for an app on the person's own computer (ADR 0156). The person ticks "Flisk AI" on the consent page, and the token answer
// then carries one key of theirs for inference.flisk.si. The key is made there with a signed call in the person's name (ADR 0129),
// passes through here once and is not stored. Its id is, so that ending the connection revokes it.
import { newestKey, signServiceJwt } from './service-jwt.js';

/** The name an app asks for in ?connectors=. It is not in the catalog: /mcp has no such connector. */
export const FLISK_AI = 'flisk-ai';
/** What the key is called in the person's list. The page cannot tell which app it is, so the name does not say one. */
export const KEY_NAME = 'App on your computer (signed in)';

const ORIGIN = 'https://inference.flisk.si';
const TIMEOUT_MS = 10_000;
const PER_RUN = 25;
const HOUR_MS = 3_600_000;

export const aiReady = (env) => Boolean(env && newestKey(env));

async function send(ctx, { login, githubId, action, why }, method, path, body) {
  const key = newestKey(ctx.env);
  const token = await signServiceJwt({ iss: 'connectors', kid: key.kid, aud: ORIGIN, login, githubId, action, why }, key.privateKey, Date.now() / 1000);
  const init = {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'flisk-connectors' },
    body: body && JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
  // Same zone, so the live Worker goes through the binding.
  return ctx.env.INFERENCE ? ctx.env.INFERENCE.fetch(ORIGIN + path, init) : ctx.deps.fetch(ORIGIN + path, init);
}

/** Makes the key: { id, key }, or { error, description } in the words of the token answer. */
export async function createAiKey(ctx, { login, githubId }) {
  const failed = { error: 'temporarily_unavailable', description: 'Flisk AI did not answer. Sign in again in a moment.' };
  if (!aiReady(ctx.env)) return failed;
  try {
    const res = await send(ctx, { login, githubId, action: 'key_create', why: 'person' }, 'POST', '/api/keys', { name: KEY_NAME });
    if (res.status === 400) return { error: 'key_limit', description: 'You have the most Flisk AI keys one person can have. Revoke one at inference.flisk.si, then sign in again.' };
    if (res.status === 403) return { error: 'access_denied', description: 'Flisk AI is not open to this account yet.' };
    const body = res.status === 201 ? await res.json() : null;
    if (typeof body?.id !== 'string' || typeof body.key !== 'string') return failed;
    return { id: body.id, key: body.key };
  } catch {
    return failed;
  }
}

/**
 * Revokes the keys of connections that have ended. A key Inference did not revoke keeps its row and is tried again: here on the
 * next ending, and once an hour (startAiKeyCleanup). Random order, so rows that keep failing cannot hold back the others.
 */
export async function revokeEndedAiKeys(ctx, connId = null) {
  if (!aiReady(ctx.env)) return;
  const { results } = await ctx.db
    .prepare('SELECT id, login, github_id, ai_key_id FROM agent_connections WHERE revoked_at IS NOT NULL AND ai_key_id IS NOT NULL AND (?1 IS NULL OR id = ?1) ORDER BY RANDOM() LIMIT ?2')
    .bind(connId, PER_RUN)
    .all();
  await Promise.all((results || []).map(async (row) => {
    try {
      const res = await send(ctx, { login: row.login, githubId: row.github_id, action: 'key_revoke', why: 'cleanup' }, 'DELETE', `/api/keys/${row.ai_key_id}`);
      // 404 from its own API: the person already removed the key there.
      if (res.status === 200 || res.status === 404) await ctx.db.prepare('UPDATE agent_connections SET ai_key_id = NULL WHERE id = ?').bind(row.id).run();
    } catch { /* tried again later */ }
  }));
}

const lastRun = { hour: -1 };

/** The first request of each hour starts it after its answer is sent; no cron, like the fleet cleanup. */
export function startAiKeyCleanup(env, ctx, fetchImpl = fetch, nowMs = Date.now(), last = lastRun) {
  if (!env || !env.DB || env.AGENTS_ENABLED !== '1' || !ctx || !aiReady(env)) return false;
  const hour = Math.floor(nowMs / HOUR_MS);
  if (hour === last.hour) return false;
  last.hour = hour;
  ctx.waitUntil(revokeEndedAiKeys({ env, db: env.DB, deps: { fetch: fetchImpl } }).catch(() => {}));
  return true;
}
