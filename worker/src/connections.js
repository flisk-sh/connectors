// GET /api/connections: one line per catalog connector with its status for this login.
// status: "connected" | "needs_reconnect" | "not_connected" for oauth and user-key,
//         "available" for platform and none (Flisk's own key or no auth),
//         "not_wired" for a platform connector with no adapter: every action answers 501 (README "Adapters").
import { ADAPTERS } from './adapters.generated.js';

// Mirrors gateway.js adapterOf: an adapter module with a call function exists for this connector.
const hasAdapter = (name) => Object.hasOwn(ADAPTERS, name) && typeof ADAPTERS[name]?.call === 'function';

export function statusOf(kind, row, wired = true) {
  if (kind === 'platform') return wired ? 'available' : 'not_wired';
  if (kind === 'none') return 'available';
import { publicCapabilities } from './catalog.js';
export function statusOf(kind, row) {
  if (kind === 'platform' || kind === 'none') return 'available';
  if (!row || row.revoked_at) return 'not_connected';
  if (row.status === 'needs_reconnect') return 'needs_reconnect';
  if (row.grant_enc && row.status === 'ok') return 'connected';
  return 'not_connected';
}

// A guest (anon) has no grants and sees only the kind none connectors, which need no sign-in.
export async function listConnections(db, login, catalog, { anon = false } = {}) {
  const { results } = anon
    ? { results: [] }
    : await db.prepare('SELECT connector, status, grant_enc, revoked_at FROM grants WHERE login = ?').bind(login).all();
  const rows = new Map((results || []).map((r) => [r.connector, r]));
  const names = anon ? catalog.names().filter((name) => catalog.get(name).kind === 'none') : catalog.names();
  return names.map((name) => {
    const desc = catalog.get(name);
    return {
      name,
      kind: desc.kind,
      title: desc.title || desc.service || name,
      status: statusOf(desc.kind, rows.get(name), hasAdapter(name)),
      actions: Array.isArray(desc.capabilities) ? desc.capabilities.length : 0,
      status: statusOf(desc.kind, rows.get(name)),
      actions: publicCapabilities(desc).length,
    };
  });
}
