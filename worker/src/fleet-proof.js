// How connectors proves itself to fleet: each call is signed for one person and one action (a JWT, ADR 0129). Until
// flisk-sh/secrets has given connectors a key, the shared FLEET_SERVICE_SECRET is used instead.
import { newestKey, signServiceJwt } from './service-jwt.js';

export const fleetReady = (env) => Boolean(env && (newestKey(env) || env.FLEET_SERVICE_SECRET));

// why: 'approved' for a read or an action a person approved in the gateway, 'cleanup' when connectors stops a computer by itself.
export async function fleetProof(env, base, { login, action, why }) {
  const key = newestKey(env);
  if (!key) return { authorization: `Bearer ${env.FLEET_SERVICE_SECRET}`, 'x-on-behalf-of': login };
  const token = await signServiceJwt({ iss: 'connectors', kid: key.kid, aud: new URL(base).origin, login, action, why }, key.privateKey, Date.now() / 1000);
  return { authorization: `Bearer ${token}` };
}
