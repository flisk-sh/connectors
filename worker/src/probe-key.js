// GEL's probe key (`gelp_` plus 32 hex), from the Worker secret GEL_PROBE_KEY that flisk-sh/secrets sets (mcpProbeKeys).
// GEL cannot use an fa1 app token: those are signed per app and live at most 5 minutes. This key opens the MCP handshake
// and tools/list on /mcp, never tools/call (gateway.js refuses it), so a leak shows the tool list and nothing else.
// Hashes are compared, not the keys, so the time a compare takes says nothing about the key.
const SHAPE = /^gelp_[a-f0-9]{32}$/;

// Claims of a probe: no login, no scopes. Only handleMcp gets them.
export const PROBE_CLAIMS = Object.freeze({ probe: true, scopes: Object.freeze([]) });

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function isProbeKey(env, req) {
  const header = req.headers.get('Authorization') || '';
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const want = (env && env.GEL_PROBE_KEY) || '';
  if (!SHAPE.test(key) || !SHAPE.test(want)) return false;
  return (await sha256(key)) === (await sha256(want));
}
