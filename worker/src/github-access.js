// The end of what a person gave Flisk at GitHub (ADR 0160), and of the files a change to their code carried (ADR 0161).
//   - Disconnecting, deleting one's data, or 30 days after connecting: the access is ended at GitHub too, and our copy is deleted.
//   - A connection that Chat signed out of stays for the person's outside agents, and ends in the same way once none of them uses it.
//   - A change that was saved, refused, or not approved in time keeps its summary and loses its files.
import { agentUses } from './agents.js';
import { appClient, freshAccess } from './oauth.js';
import { openGrant, revokeOne } from './vault.js';

const TIMEOUT_MS = 8000;
const ENDS_PER_RUN = 10; // each may ask GitHub twice, and a request may make 50 calls
// The gateway's 10 minutes to approve and 5 to run. Nothing can still need the files after that.
const FILES_KEPT_SECONDS = 900;
export const FORGET = Object.freeze({ connector: 'github', action: 'save_change' });
export const carriesFiles = (row) => row.connector === FORGET.connector && row.action === FORGET.action;

const basic = (id, secret) => `Basic ${btoa(`${id}:${secret}`)}`;

/** Ends the app's access to this person's account at GitHub. True when GitHub says it is over. It never throws: our copy goes either way. */
export async function endAtGithub({ env, deps, catalog }, row) {
  try {
    const desc = catalog.get('github');
    const client = appClient(desc, env);
    if (!client?.secret || !row.grant_enc) return false;
    const grant = await openGrant(env, row.login, row.connector, row.grant_enc);
    const access = await freshAccess(desc, env, deps, grant);
    if (!access) return false;
    const res = await deps.fetch(`https://api.github.com/applications/${encodeURIComponent(client.id)}/grant`, {
      method: 'DELETE', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: basic(client.id, client.secret), accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28', 'user-agent': 'flisk-connectors' },
      body: JSON.stringify({ access_token: access }),
    });
    return res.status === 204;
  } catch {
    return false;
  }
}

/** Before a disconnect deletes our copy: ends what this login gave at GitHub, when there is something. */
export async function endGithubOf(ctx, login) {
  const row = await ctx.db.prepare("SELECT login, connector, grant_enc FROM grants WHERE login = ? AND connector = 'github' AND grant_enc IS NOT NULL").bind(login).first();
  return row ? endAtGithub(ctx, row) : false;
}

/** The files of one change that is over. */
export const forgetFiles = (db, id) => db.prepare("UPDATE pending SET args_json = '{}' WHERE id = ?").bind(id).run();

export async function cleanGithub(ctx) {
  const { db, deps } = ctx;
  const now = deps.now();
  await db.prepare("UPDATE pending SET args_json = '{}' WHERE connector = ? AND action = ? AND created < ? AND args_json != '{}'").bind(FORGET.connector, FORGET.action, now - FILES_KEPT_SECONDS).run();
  const { results = [] } = await db.prepare('SELECT login, connector, grant_enc FROM grants WHERE ends_at IS NOT NULL AND ends_at <= ? AND grant_enc IS NOT NULL ORDER BY ends_at LIMIT ?').bind(now, ENDS_PER_RUN).all();
  for (const row of results) {
    await endAtGithub(ctx, row);
    await revokeOne(db, row.login, row.connector, now);
  }
  // Kept only for an outside agent, which may be gone by now.
  const { results: closed = [] } = await db.prepare("SELECT login, connector, grant_enc FROM grants WHERE connector = 'github' AND closed_to IS NOT NULL AND grant_enc IS NOT NULL ORDER BY RANDOM() LIMIT ?").bind(ENDS_PER_RUN).all();
  for (const row of closed) {
    if (await agentUses(ctx, row.login, row.connector)) continue;
    await endAtGithub(ctx, row);
    await revokeOne(db, row.login, row.connector, now);
  }
  return results.length;
}

const last = { hour: -1 };
/** Called on every request: the first of each hour starts the cleanup, after its answer is sent. There is no free cron (fleet-cleanup.js). */
export function startGithubCleanup(env, ctx, deps, state = last) {
  if (!env?.DB || !ctx) return false;
  const hour = Math.floor(deps.now() / 3600);
  if (hour === state.hour) return false;
  state.hour = hour;
  ctx.waitUntil(cleanGithub({ env, db: env.DB, deps, catalog: deps.catalog }).catch(() => console.log('github cleanup failed')));
  return true;
}
