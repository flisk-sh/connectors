// Catalog lookups. The catalog is {name: description} (the connectors/*.json files).
// Production uses CATALOG from catalog.generated.js; tests inject their own object.
import { fleetReady } from './fleet-proof.js';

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

// A connector whose platformEnv names a <X>_ENABLED flag (google-drive: GDRIVE_ENABLED, ADR 0103; slack: SLACK_ENABLED, ADR 0105)
// stays off until that flag is exactly 'true'. Its connect start and callback refuse (oauth.js enabledFlagOff, the same rule),
// /api/connections reports it not_available, and the adapter gates its calls too.
export function connectorEnabled(desc, env) {
  return !(Array.isArray(desc?.platformEnv) ? desc.platformEnv : []).some((name) => /_ENABLED$/.test(name) && env?.[name] !== 'true');
}

// A platform connector needs every platformEnv name set to a non-empty value (github-app: GITHUB_APP_ID and GITHUB_APP_KEY,
// until the App is registered). Without them its adapter has no key to call with, so /api/connections does not say it is available.
// A connector that is not a platform connector has nothing to check here.
export function platformConfigured(desc, env) {
  if (desc?.kind !== 'platform') return true;
  const names = Array.isArray(desc.platformEnv) ? desc.platformEnv : [];
  // FS1_KEY and FLEET_SERVICE_SECRET do the same job until the secret is gone, so one of them is enough (fleet-proof.js).
  const fleetKeys = names.includes('FS1_KEY') ? ['FS1_KEY', 'FLEET_SERVICE_SECRET'] : [];
  if (fleetKeys.length && !fleetReady(env)) return false;
  return names.filter((name) => !fleetKeys.includes(name)).every((name) => typeof env?.[name] === 'string' && env[name] !== '');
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
      return [...byName.keys()].sort((a, b) => a.localeCompare(b));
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
