// GET /api/connections: one line per catalog connector with its status for this login.
// status: "connected" | "needs_reconnect" | "not_connected" for oauth and user-key,
//         "available" for none (no auth) and for a platform connector whose platformEnv names are all set (Flisk's own key),
//         "not_wired" for a platform connector with no adapter: every action answers 501 (README "Adapters"),
//         "not_available" for a platform connector whose platformEnv names are not all set (github-app until its App is registered),
//         and for a connector whose enable flag (catalog.js connectorEnabled) is not 'true', whatever grant is stored.
import { ADAPTERS } from './adapters.generated.js';
import { connectorEnabled, platformConfigured, publicCapabilities } from './catalog.js';
import { notTheirs } from './github-id.js';
import { closedTo } from './vault.js';

// Mirrors gateway.js adapterOf: an adapter module with a call function exists for this connector.
const hasAdapter = (name) => Object.hasOwn(ADAPTERS, name) && typeof ADAPTERS[name]?.call === 'function';

export function statusOf(kind, row, wired = true, enabled = true) {
  if (kind === 'platform') {
    if (!wired) return 'not_wired';
    return enabled ? 'available' : 'not_available';
  }
  if (kind === 'none') return 'available';
  if (!enabled) return 'not_available';
  if (!row || row.revoked_at) return 'not_connected';
  if (row.status === 'needs_reconnect') return 'needs_reconnect';
  if (row.grant_enc && row.status === 'ok') return 'connected';
  return 'not_connected';
}

// A guest (anon) has no grants and sees only the kind none connectors, which need no sign-in.
export async function listConnections(db, login, catalog, { anon = false, env, githubId, app } = {}) {
  const { results } = anon
    ? { results: [] }
    : await db.prepare('SELECT connector, status, grant_enc, revoked_at, github_id, closed_to FROM grants WHERE login = ?').bind(login).all();
  const rows = new Map((results || []).filter((r) => !notTheirs(r.github_id, githubId) && !closedTo(r, app)).map((r) => [r.connector, r]));
  const names = anon ? catalog.names().filter((name) => catalog.get(name).kind === 'none') : catalog.names();
  return names.map((name) => {
    const desc = catalog.get(name);
    return {
      name,
      kind: desc.kind,
      title: desc.title || desc.service || name,
      status: statusOf(desc.kind, rows.get(name), hasAdapter(name), connectorEnabled(desc, env) && platformConfigured(desc, env)),
      // Same set as describe: a returnsSecret action is never exposed, so it is not counted.
      actions: publicCapabilities(desc).filter((c) => c.returnsSecret !== true).length,
    };
  });
}
