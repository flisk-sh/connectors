// Connect for a user-key connector whose grant comes from login.flisk.si (ADR 0106, commerce). Login runs the provider's
// consent page and posts the opaque grant back to us; login alone can open it. The grant is sealed in the vault like any
// other grant (kind user-key: the stored "access" is the grant). Nothing here reads, prints or returns the grant.
//
//   POST /connect/<name>/start            form t (manage) + return: 302 to login's /start with connect=<connect>
//                                         and return=<this origin>/connect/<name>/done?s=<state>
//   POST /connect/<name>/done?s=<state>  login's form post: field flisk_<connect>_grant (must start with t1.) and
//                                         field flisk_token (an fa1 token signed with env.APP_SECRETS.login, app "login",
//                                         naming the login that consented). The token's login must be the starter's login.
//                                         Needs the state cookie set by start AND the same state. 303 to return. The state is
//                                         single-use: a successful done claims it (connect_states), and a repeat answers 400 state.
//
// The state cookie is SameSite=None: login's form post back is cross-site and a Lax cookie would not be sent with it.

import { AppTokenError, timingSafeEqual, verifyAppToken } from './app-token.js';
import { encodeUtf8 } from './base64url.js';
import { NO_STORE, appSecrets, json } from './http.js';
import { connectStartForm, cookieName, cookieValue, pendingInfo, PENDING_SECONDS } from './oauth.js';
import { openAt, sealAt, saveGrant } from './vault.js';

export const LOGIN_ORIGIN_DEFAULT = 'https://login.flisk.si';

// A connector whose grant comes from login's connect flow: kind user-key, auth login.flisk.si, and the connect name login uses.
export function isLoginBrokered(desc) {
  return !!desc && desc.kind === 'user-key' && desc.auth === 'login.flisk.si' && typeof desc.connect === 'string' && desc.connect.length > 0;
}

// The form field login posts the grant in: flisk_<connect>_grant with dashes as underscores (thor -> flisk_thor_grant).
export const grantField = (connect) => `flisk_${connect.replace(/-/g, '_')}_grant`;

// The login that consented, from login's flisk_token. Only a token that login signed (app "login", not anon) counts. Any
// other reading is null, and then the grant is not stored. With no login secret configured nothing verifies (fails closed).
async function consentingLogin(env, deps, token) {
  try {
    const claims = await verifyAppToken(token, { secrets: appSecrets(env), now: deps.now() });
    return claims.app === 'login' && !claims.anon ? claims.login : null;
  } catch (err) {
    if (err instanceof AppTokenError) return null;
    throw err;
  }
}

const setCookie = (name, value, age) => `${cookieName(name)}=${value}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=${age}`;

// POST /connect/<name>/start: remember the state (sealed, with the starter's login), then send the visitor to login.
export async function startLoginConnect(req, ctx, desc) {
  const { env, deps } = ctx;
  const started = await connectStartForm(req, ctx, desc.name);
  if (started.response) return started.response;
  const { claims, ret } = started;

  const state = crypto.randomUUID();
  const origin = new URL(req.url).origin;
  const back = new URL(`/connect/${desc.name}/done`, origin);
  back.searchParams.set('s', state);
  const to = new URL('/start', env.LOGIN_ORIGIN || LOGIN_ORIGIN_DEFAULT);
  to.searchParams.set('connect', desc.connect);
  to.searchParams.set('return', back.href);

  const sealed = await sealAt(env, pendingInfo(desc.name), {
    state,
    login: claims.login,
    ret,
    e: deps.now() + PENDING_SECONDS,
  });
  const headers = new Headers({ location: to.href, 'cache-control': NO_STORE });
  headers.append('set-cookie', setCookie(desc.name, sealed, PENDING_SECONDS));
  return new Response(null, { status: 302, headers });
}

// POST /connect/<name>/done: login's form post. Stores the grant under the login that started the connect, and only when
// login's token names that same login (a grant consented by another login is refused, not stored under the starter).
export async function loginConnectDone(req, ctx, desc) {
  const { env, deps, db } = ctx;
  const url = new URL(req.url);
  const cookie = cookieValue(req, cookieName(desc.name));
  const pending = cookie ? await openAt(env, pendingInfo(desc.name), cookie) : null;
  if (!pending || !(pending.e > deps.now()) || typeof pending.state !== 'string') return json(400, { error: 'state' });
  const given = url.searchParams.get('s') || '';
  if (!timingSafeEqual(encodeUtf8(given), encodeUtf8(pending.state))) return json(400, { error: 'state' });

  const back = new URL(pending.ret);
  const headers = new Headers({ 'cache-control': NO_STORE });
  headers.append('set-cookie', setCookie(desc.name, '', 0));
  const form = await req.formData().catch(() => null);
  const grant = String(form?.get(grantField(desc.connect)) || '');
  const owner = await consentingLogin(env, deps, String(form?.get('flisk_token') || ''));
  if (!grant.startsWith('t1.') || owner !== pending.login) {
    back.searchParams.set('connect_error', desc.name);
    headers.set('location', back.href);
    return new Response(null, { status: 303, headers });
  }

  // Single-use: the first successful done claims the state. INSERT OR IGNORE changes no row when it was already used, so a
  // repeat (or a concurrent one) is refused before the grant is stored again.
  const now = deps.now();
  await db.prepare('DELETE FROM connect_states WHERE expires <= ?').bind(now).run();
  const claimed = await db.prepare('INSERT OR IGNORE INTO connect_states (state, expires) VALUES (?, ?)').bind(pending.state, pending.e).run();
  const changed = claimed && claimed.meta ? claimed.meta.changes : (claimed && claimed.changes) || 0;
  if (changed !== 1) return json(400, { error: 'state' });

  await saveGrant(db, env, pending.login, desc.name, { access: grant, refresh: '', expires: null }, now);
  back.searchParams.set('connected', desc.name);
  headers.set('location', back.href);
  return new Response(null, { status: 303, headers });
}
