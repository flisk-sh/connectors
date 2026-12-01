// fa1 app tokens: how an app's server tells connectors who the user is.
//
//   token = "fa1." + b64url(JSON payload) + "." + b64url(HMAC-SHA256(secret_for_app, "fa1." + b64url(JSON payload)))
//   payload = {"app": "chat"|"account"|"build"|"code", "login": "<github login>", "exp": <unix s>, "scopes": [...]}
//
// The token is never put in a URL and never given to a browser. Apps mint it with their own
// CONNECTORS_APP_SECRETS value; connectors verify it with env.APP_SECRETS[app].

import { b64urlToBytes, b64urlToUtf8, bytesToB64url, encodeUtf8, utf8ToB64url } from './base64url.js';

export const TOKEN_PREFIX = 'fa1';
export const MAX_TTL_SECONDS = 300;
export const SCOPES = ['read', 'write', 'spend', 'approve', 'manage'];
export const APPS = ['chat', 'account', 'build', 'code'];
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
// A guest: an anonymous chat visitor. Accepted, but claims.anon is true and the gateway limits it.
const ANON_LOGIN = /^anon-[0-9a-f]{8,64}$/;

export class AppTokenError extends Error {
  constructor(reason) {
    super(`app token refused: ${reason}`);
    this.name = 'AppTokenError';
    this.reason = reason;
  }
}

async function hmacSha256(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw',
    encodeUtf8(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encodeUtf8(text)));
}

// Constant-time comparison of two byte arrays (lengths are public).
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// Mint a token. Used by apps (with their own secret) and by tests.
export async function signAppToken(payload, secret) {
  const head = `${TOKEN_PREFIX}.${utf8ToB64url(JSON.stringify(payload))}`;
  const sig = await hmacSha256(secret, head);
  return `${head}.${bytesToB64url(sig)}`;
}

// Verify a token. `secrets` is the parsed env.APP_SECRETS object; `now` is unix seconds.
// Returns the claims {app, login, exp, scopes} (plus anon: true for a guest login) or throws AppTokenError(reason).
export async function verifyAppToken(token, { secrets, now }) {
  if (typeof token !== 'string') throw new AppTokenError('format');
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) throw new AppTokenError('format');
  const [, payloadPart, sigPart] = parts;

  let payload;
  try {
    payload = JSON.parse(b64urlToUtf8(payloadPart));
  } catch {
    throw new AppTokenError('payload');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AppTokenError('payload');

  const app = payload.app;
  if (typeof app !== 'string' || !Object.prototype.hasOwnProperty.call(secrets || {}, app)) {
    throw new AppTokenError('unknown_app');
  }
  const secret = secrets[app];
  if (typeof secret !== 'string' || secret.length === 0) throw new AppTokenError('unknown_app');

  let given;
  try {
    given = b64urlToBytes(sigPart);
  } catch {
    throw new AppTokenError('signature');
  }
  const expected = await hmacSha256(secret, `${TOKEN_PREFIX}.${payloadPart}`);
  if (!timingSafeEqual(expected, given)) throw new AppTokenError('signature');

  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) throw new AppTokenError('exp');
  if (!(exp > now)) throw new AppTokenError('expired');
  if (exp > now + MAX_TTL_SECONDS) throw new AppTokenError('exp_too_far');

  const login = payload.login;
  const anon = typeof login === 'string' && ANON_LOGIN.test(login);
  if (typeof login !== 'string' || (!anon && (!LOGIN.test(login) || /^anon-/i.test(login)))) {
    throw new AppTokenError('login');
  }

  const scopes = payload.scopes;
  if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === 'string' && SCOPES.includes(s))) {
    throw new AppTokenError('scopes');
  }

  return anon ? { app, login, exp, scopes, anon: true } : { app, login, exp, scopes };
}
