// How connectors answers account.flisk.si when a person downloads or deletes their data (ADR 0136). The rules of the two calls are
// in person-data.js, which is shared. This file says what the vault keeps, and in which order it goes.
import { stopPod } from './fleet-cleanup.js';
import { fleetReady } from './fleet-proof.js';
import { endAtGithub } from './github-access.js';
import { claimLogin } from './github-id.js';
import { json } from './http.js';
import { MAIL_DOMAIN } from './mailbox-limits.js';
import { personData } from './person-data.js';
import * as jwt from './service-jwt.js';
import { CALLERS as READERS } from './service-callers.js';
import { openGrant } from './vault.js';

const HOUR = 3600;
const BACKUP_DAYS = 30;
const APPROVAL_MAX = 900; // an approved change that still says "running" after this is one that died
const REVOKE_TIMEOUT_MS = 8000;
const STOPPED = new Set([200, 404, 410]);
const STOPS_PER_CALL = 30; // Cloudflare allows 50 outgoing calls a request; account asks again for the rest
const GONE = 'Connectors deleted its copy.';

// Where a company takes back what it gave Flisk, without a client secret, because connectors has none. `client`: it wants our public
// client id too (RFC 7009). GitHub asks for the secret of our app there (github-access.js). Notion asks for one too, so the person ends that one.
const REVOKE = {
  'google-drive': { url: 'https://oauth2.googleapis.com/revoke', client: true },
  linear: { url: 'https://api.linear.app/oauth/revoke', client: true },
  thor: { url: 'https://auth.thorcommerce.io/oauth2/revoke', client: true },
  slack: { url: 'https://slack.com/api/auth.revoke', says: 'revoked' }, // answers 200 for a failure too
};

const iso = (seconds) => (seconds == null ? null : new Date(seconds * 1000).toISOString());
const rows = async (stmt) => (await stmt.all()).results || [];
// "google-drive" is "Google Drive" for a person.
export const titleOf = (name) => name.split('-').map((w) => (w === 'github' ? 'GitHub' : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
// A computer's id can hold a token after "~".
const shortId = (id) => String(id).split('~')[0];

async function read({ db, deps }, person) {
  await claimLogin(db, deps.fetch, person);
  const id = person.githubId;
  const mine = (sql) => rows(db.prepare(sql).bind(id));
  const [grants, asked, computers, reviews, agents, calls, boxes, mails] = await Promise.all([
    mine('SELECT connector, status, updated, revoked_at FROM grants WHERE github_id = ? ORDER BY connector'),
    mine('SELECT app, connector, action, summary, created, status FROM pending WHERE github_id = ? ORDER BY created'),
    mine('SELECT id, url, created, until FROM fleet_pods WHERE github_id = ? ORDER BY created'),
    mine('SELECT repo, updated FROM auto_repos WHERE github_id = ? ORDER BY repo'),
    mine('SELECT id, client_name, connectors, created, last_used, revoked_at FROM agent_connections WHERE github_id = ? ORDER BY created'),
    mine('SELECT c.conn_id, c.at, c.connector, c.action, c.code FROM agent_calls c JOIN agent_connections a ON a.id = c.conn_id WHERE a.github_id = ? ORDER BY c.at'),
    mine('SELECT address, task, created, closed_at, delete_after FROM mailboxes WHERE github_id = ? ORDER BY created'),
    mine('SELECT m.address, m.received, m.sender, m.subject, m.body, m.size, m.note FROM mails m JOIN mailboxes b ON b.address = m.address WHERE b.github_id = ? ORDER BY m.id'),
  ]);
  return {
    connections: grants.map(({ connector, ...g }) => ({ to: titleOf(connector), ...g })),
    changes_you_were_asked_about: asked.map((p) => ({ ...p, created: iso(p.created) })),
    computers: computers.map((c) => ({ ...c, id: shortId(c.id) })),
    automatic_reviews: reviews,
    agents: agents.map((a) => ({
      name: a.client_name, connectors: JSON.parse(a.connectors), created: iso(a.created), last_used: iso(a.last_used), disconnected: iso(a.revoked_at),
      calls: calls.filter((c) => c.conn_id === a.id).map(({ conn_id: _, at, ...c }) => ({ at: iso(at), ...c })),
    })),
    mailboxes: boxes.map(({ address, ...b }) => ({
      ...b, address: `${address}@${MAIL_DOMAIN}`, created: iso(b.created), closed_at: iso(b.closed_at), delete_after: iso(b.delete_after),
      mails: mails.filter((m) => m.address === address).map(({ address: _, received, ...m }) => ({ received: iso(received), ...m })),
    })),
    not_in_this_file: ['The access and keys you gave to Flisk.', 'The full text of each change you were asked about, because it can hold a key. The summary says what it was.'],
  };
}

// True when the company says the access is over. Its answer never stops a deletion.
async function takeBack(ctx, row) {
  if (row.connector === 'github') return endAtGithub(ctx, row);
  const { env, deps, catalog } = ctx;
  const at = REVOKE[row.connector];
  if (!at) return false;
  try {
    const grant = await openGrant(env, row.login, row.connector, row.grant_enc);
    const body = new URLSearchParams({ token: grant.refresh || grant.access });
    if (at.client) body.set('client_id', catalog.get(row.connector).oauth.client);
    const res = await deps.fetch(at.url, {
      method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'flisk-connectors' },
    });
    return res.status === 200 && (!at.says || (await res.json())[at.says] === true);
  } catch {
    return false;
  }
}

async function remove(ctx, person) {
  const { db, env, deps, catalog } = ctx;
  await claimLogin(db, deps.fetch, person);
  const id = person.githubId;
  const now = deps.now();
  // An approved change may be starting a computer right now. Nothing is deleted; account asks again.
  if (await db.prepare("SELECT 1 AS busy FROM pending WHERE github_id = ? AND status = 'running' AND created > ? LIMIT 1").bind(id, now - APPROVAL_MAX).first()) return { status: 'in_progress', stays: [] };

  // 1. Stop the computers. If one cannot be stopped, nothing is deleted.
  const computers = await rows(db.prepare('SELECT id, login, github_id FROM fleet_pods WHERE github_id = ? ORDER BY created LIMIT ?').bind(id, STOPS_PER_CALL));
  if (computers.length && !fleetReady(env)) throw new Error('fleet cannot be asked');
  const stopped = await Promise.all(computers.map((row) => stopPod(env, deps.fetch, row)));
  if (!stopped.every((status) => STOPPED.has(status))) throw new Error('a computer could not be stopped');
  if (computers.length === STOPS_PER_CALL) {
    await db.batch(computers.map((row) => db.prepare('DELETE FROM fleet_pods WHERE id = ?').bind(row.id)));
    return { status: 'in_progress', stays: [] };
  }

  // 2. Agents lose their access first, then what other companies gave.
  const agentsOf = 'SELECT id FROM agent_connections WHERE github_id = ?';
  await db.batch([
    db.prepare(`DELETE FROM agent_tokens WHERE conn_id IN (${agentsOf})`).bind(id),
    db.prepare("DELETE FROM agent_tokens WHERE kind = 'code' AND json_extract(data, '$.id') = ?").bind(id),
  ]);
  const grants = await rows(db.prepare('SELECT login, connector, grant_enc FROM grants WHERE github_id = ? AND grant_enc IS NOT NULL ORDER BY connector').bind(id));
  const over = await Promise.all(grants.map((row) => takeBack(ctx, row)));
  const reviews = await db.prepare('SELECT 1 AS some FROM auto_repos WHERE github_id = ? LIMIT 1').bind(id).first();

  // 3. The rows.
  const tables = ['grants', 'pending', 'fleet_pods', 'auto_repos', 'mailboxes'];
  await db.batch([
    db.prepare('DELETE FROM mails WHERE address IN (SELECT address FROM mailboxes WHERE github_id = ?)').bind(id),
    ...tables.map((t) => db.prepare(`DELETE FROM github_id_checked WHERE login IN (SELECT login FROM ${t} WHERE github_id = ?)`).bind(id)),
    db.prepare('DELETE FROM github_id_checked WHERE login = ?').bind(person.login),
    ...tables.map((t) => db.prepare(`DELETE FROM ${t} WHERE github_id = ?`).bind(id)),
    db.prepare(`DELETE FROM agent_calls WHERE conn_id IN (${agentsOf})`).bind(id),
    db.prepare('DELETE FROM agent_connections WHERE github_id = ?').bind(id),
  ]);

  const left = grants.filter((_, i) => !over[i]).map(({ connector }) => (catalog.get(connector)?.kind === 'oauth'
    ? { what: `Flisk's access to your ${titleOf(connector)} account`, why: `${GONE} To end the access itself, remove Flisk in your account there.`, until: null }
    : { what: `Your key for ${titleOf(connector)}`, why: `${GONE} Only you can end the key itself, where you made it.`, until: null }));
  return {
    status: 'completed',
    stays: [
      ...left,
      ...(reviews ? [{ what: 'The Flisk app on your GitHub repositories', why: 'Automatic reviews are off. Only you can remove the app, in your GitHub settings.', until: null }] : []),
      { what: "Copies in our provider's backups", why: 'They cannot be deleted one by one. They expire by themselves.', until: iso(now + BACKUP_DAYS * 24 * HOUR).slice(0, 10) },
    ],
  };
}

// Used tokens and the people deleted in the last hour live in connect_states, the table of things that work once and then expire.
async function firstUse(db, { jti, exp }, now) {
  await db.prepare('DELETE FROM connect_states WHERE expires <= ?').bind(now).run();
  const res = await db.prepare('INSERT OR IGNORE INTO connect_states (state, expires) VALUES (?, ?)').bind(`fs1:${jti}`, exp).run();
  return (res.meta?.changes ?? 0) === 1;
}
const recent = async (db, now) => (await db.prepare("SELECT COUNT(*) AS n FROM connect_states WHERE state LIKE 'person:%' AND expires > ?").bind(now).first()).n;
async function countDelete(db, { githubId }, now) {
  await db.prepare('INSERT INTO connect_states (state, expires) VALUES (?, ?) ON CONFLICT(state) DO UPDATE SET expires = excluded.expires').bind(`person:${githubId}`, now + HOUR).run();
  return recent(db, now);
}

// GET /fs1/check, where flisk-sh/secrets tests a new key of a caller before the caller gets it.
async function checkKey(req, env, origin, now) {
  const callers = jwt.callersWithKeys(Object.fromEntries(['account', ...Object.keys(READERS)].map((name) => [name, { actions: ['check'], why: ['cleanup'] }])), env);
  try {
    await jwt.verifyServiceJwt(jwt.serviceJwtOf(req), { callers, aud: origin, action: 'check', now });
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    if (!(err instanceof jwt.ServiceJwtError)) throw err;
    return json(401, { error: 'unauthorized' });
  }
}

/** The answer to /person-data and /fs1/check, or null for every other path. */
export async function personRoutes(req, ctx) {
  const { env, db, deps } = ctx;
  const { origin: here, pathname } = new URL(req.url);
  const origin = env?.PUBLIC_ORIGIN || here;
  if (req.method === 'GET' && pathname === '/fs1/check') return checkKey(req, env ?? {}, origin, deps.now());
  return personData(req, {
    jwt, env: env ?? {}, service: 'connectors', origin, now: deps.now() * 1000,
    read: (person) => read(ctx, person),
    remove: (person) => remove(ctx, person),
    firstUse: (used) => firstUse(db, used, deps.now()),
    countDelete: (person) => countDelete(db, person, deps.now()),
    recent: () => recent(db, deps.now()),
  });
}
