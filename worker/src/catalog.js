// Catalog lookups. The catalog is {name: description} (the connectors/*.json files).
// Production uses CATALOG from catalog.generated.js; tests inject their own object.

export const KINDS = ['oauth', 'user-key', 'platform', 'none'];
const PLATFORM_AUTH = ['fleet-key', 'host-key', 'google-api-key'];
const NAME = /^[a-z0-9-]+$/;

// Kind of a connector. An explicit valid "kind" wins; otherwise it is derived:
// auth none -> none; oauth block -> oauth; fleet-key|host-key|google-api-key -> platform; else user-key.
export function kindOf(desc) {
  if (desc && KINDS.includes(desc.kind)) return desc.kind;
  if (!desc || typeof desc !== 'object') return 'user-key';
  if (desc.auth === 'none') return 'none';
  if (desc.oauth !== undefined && desc.oauth !== null) return 'oauth';
  if (PLATFORM_AUTH.includes(desc.auth)) return 'platform';
  return 'user-key';
}

// The actions a caller may see: internal ones (the review-bot reads, run only on the internal review path) are left out.
export function publicCapabilities(desc) {
  return (Array.isArray(desc?.capabilities) ? desc.capabilities : []).filter((c) => c.internal !== true);
}

// Connectors that stay off until a Worker env flag is 'true' (google-drive: ADR 0103 step 1). Their connect start and
// callback refuse, and /api/connections reports them not_available, until the flag is set. The adapter gates its calls too.
const ENABLE_FLAGS = { 'google-drive': 'GDRIVE_ENABLED' };
export function connectorEnabled(name, env) {
  if (!Object.hasOwn(ENABLE_FLAGS, name)) return true;
  return env?.[ENABLE_FLAGS[name]] === 'true';
}

export function createCatalog(source) {
  const byName = new Map(Object.entries(source || {}));

  function get(name) {
    if (typeof name !== 'string' || !NAME.test(name) || !byName.has(name)) return null;
    const desc = byName.get(name);
    return { ...desc, name, kind: kindOf(desc) };
  }

  return {
    names() {
      return [...byName.keys()].sort();
    },
    get,
    // The capability of one action, or null when the connector or action is unknown.
    capability(name, actionId) {
      const connector = get(name);
      if (!connector || !Array.isArray(connector.capabilities)) return null;
      return connector.capabilities.find((c) => c.id === actionId) || null;
    },
  };
}
