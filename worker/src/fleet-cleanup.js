// The hourly cleanup of fleet computers (ADR 0110, migration step 2). Every due row of fleet_pods is stopped on fleet by a
// direct call from this Worker, as the owner of the row: no gateway, no pending path, since the cleanup is not a model action.
// There is no cron: the free plan allows 5 cron triggers per account and they are used (Cloudflare error 10072), so a normal
// request starts the cleanup, at most once an hour (startFleetCleanup).
// The route comes from the fleet-computers adapter, and the call is signed like the adapter's, with the reason "cleanup".
// A row is deleted when fleet answers 200, 404 or 410 (already gone counts as stopped). Any other answer, or a failed call,
// keeps the row and records retry_at, which moves it behind the rows not yet tried. Nothing is logged, and the secret is never returned.
import { FLEET_TIMEOUT_MS, ROUTES } from './adapters/fleet-computers.js';
import { fleetProof, fleetReady } from './fleet-proof.js';

const DEFAULT_URL = 'https://fleet.flisk.si'; // the adapter's default; FLEET_URL is an https override there
const DUE_PER_RUN = 25;
const DONE = new Set([200, 404, 410]);
const HOUR_MS = 3_600_000;

// Same rule as the adapter's base(): an https FLEET_URL override, else fleet.flisk.si.
function fleetBase(env) {
  const v = env && typeof env.FLEET_URL === 'string' ? env.FLEET_URL : '';
  return /^https:\/\/[^\s]+$/.test(v) ? v.replace(/\/+$/, '') : DEFAULT_URL;
}

// One pod_stop as the row's owner. Returns the HTTP status; a network failure throws and the caller keeps the row.
export async function stopPod(env, fetchImpl, row) {
  const [method, path] = ROUTES.pod_stop;
  const base = fleetBase(env);
  const res = await fetchImpl(`${base}${path.replace('{id}', () => encodeURIComponent(row.id))}`, {
    method,
    // Bounded like every fleet call, so one hung pod cannot stall the hourly run; a timeout throws and the row is kept.
    signal: AbortSignal.timeout(FLEET_TIMEOUT_MS),
    headers: {
      ...(await fleetProof(env, base, { login: row.login, githubId: row.github_id, action: 'pod_stop', why: 'cleanup' })),
      accept: 'application/json',
      'user-agent': 'flisk-connectors',
    },
    redirect: 'manual',
  });
  return res.status;
}

// Stops the due rows (until before now, at most DUE_PER_RUN per run). Rows are taken in order of their last try (retry_at, or until
// when never tried), so a row that keeps failing goes to the back and cannot starve the due rows behind it.
// Returns how many were due and stopped.
export async function cleanFleetPods(env, fetchImpl = fetch, now = new Date().toISOString()) {
  if (!env || !env.DB || !fleetReady(env)) return { due: 0, stopped: 0 };
  const { results = [] } = await env.DB.prepare(
    'SELECT id, login, github_id FROM fleet_pods WHERE until < ? ORDER BY COALESCE(retry_at, until) LIMIT ?',
  )
    .bind(now, DUE_PER_RUN)
    .all();
  let stopped = 0;
  for (const row of results) {
    let status = 0;
    try {
      status = await stopPod(env, fetchImpl, row);
    } catch {
      status = 0; // a network failure keeps the row
    }
    if (DONE.has(status)) {
      await env.DB.prepare('DELETE FROM fleet_pods WHERE id = ?').bind(row.id).run();
      stopped++;
    } else {
      await env.DB.prepare('UPDATE fleet_pods SET retry_at = ? WHERE id = ?').bind(now, row.id).run();
    }
  }
  return { due: results.length, stopped };
}

const lastRun = { hour: -1 };

// Called on every request: the first one of each hour starts the cleanup after its answer is sent (waitUntil). Off unless
// FLEET_CLEANUP_ENABLED is exactly "1". The hour is kept per isolate, so two isolates can both run it; that is harmless, because
// a computer that is already stopped answers 404 and counts as done. Returns whether it started a run.
export function startFleetCleanup(env, ctx, fetchImpl = fetch, nowMs = Date.now(), last = lastRun) {
  if (!env || env.FLEET_CLEANUP_ENABLED !== '1' || !ctx) return false;
  const hour = Math.floor(nowMs / HOUR_MS);
  if (hour === last.hour) return false;
  last.hour = hour;
  ctx.waitUntil(cleanFleetPods(env, fetchImpl, new Date(nowMs).toISOString()));
  return true;
}
