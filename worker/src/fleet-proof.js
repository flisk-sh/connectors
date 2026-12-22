// How connectors proves itself to fleet: each call is signed for one person and one action (a JWT, ADR 0129).
// Without a signing key from flisk-sh/secrets, connectors cannot call fleet.
import { newestKey, signServiceJwt } from './service-jwt.js';

export const fleetReady = (env) => Boolean(env && newestKey(env));

// why: 'approved' for a read or an action a person approved in the gateway, 'cleanup' when connectors stops a computer by itself.
export async function fleetProof(env, base, { login, githubId, action, why }) {
  const key = newestKey(env);
  if (!key) throw Object.assign(new Error('fleet is not configured'), { status: 503 });
  const token = await signServiceJwt({ iss: 'connectors', kid: key.kid, aud: new URL(base).origin, login, githubId, action, why }, key.privateKey, Date.now() / 1000);
  return { authorization: `Bearer ${token}` };
}
