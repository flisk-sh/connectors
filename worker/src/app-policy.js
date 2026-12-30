// What each app that can sign an fa1 token may do (ADR 0123). A token says what the app asked for; this list says what it
// may have. Connections stay shared by login: this limits the app, not the grant.
//
//   origin   the only Origin whose page may post a connect start for this app
//   scopes   scopes a token of this app keeps (others are dropped)
//   call     connectors whose actions it may run: '*' or a list of names
//   connect  connectors it may start a connect for: '*' or a list of names
//
// Every listed app may also run the reads a signed-out guest may (no account, no vault): those are on by default.
// An app not listed here may do nothing.

import { SCOPES } from './app-token.js';

export const APP_POLICY = Object.freeze({
  chat: { origin: 'https://chat.flisk.si', scopes: SCOPES, call: '*', connect: '*' },
  // The account page lists, connects and revokes. It never runs an action itself. It approves the changes an outside agent
  // waits with (ADR 0128), and only those: a row of another app is still that app's to approve (approvePending).
  account: { origin: 'https://account.flisk.si', scopes: ['read', 'manage', 'approve'], call: [], connect: '*' },
  // Only the open reads until they use more. Add connectors here when they do.
  build: { origin: 'https://build.flisk.si', scopes: ['read'], call: [], connect: [] },
  code: { origin: 'https://code.flisk.si', scopes: ['read'], call: [], connect: [] },
  // platform.flisk.si signs no app token. Its signed calls for the Analytics tag and GEL run github with these rights (ADR 0177).
  platform: { origin: null, scopes: ['read', 'write', 'approve'], call: ['github'], connect: [] },
  // An outside agent (ADR 0128). It reads, writes and spends like any app, but a write or a spend waits for the person, and it
  // never approves or manages. It has no origin: it posts no connect start. The connectors it may call are the ones the
  // person ticked, kept on the connection and checked in the gateway (claims.connectors).
  agent: { origin: null, scopes: ['read', 'write', 'spend'], call: '*', connect: [] },
});

const NOTHING = Object.freeze({ origin: null, scopes: [], call: [], connect: [] });

export const policyOf = (deps, app) => {
  const table = deps.appPolicy || APP_POLICY;
  return Object.hasOwn(table, app) ? table[app] : NOTHING;
};

export const isListedApp = (deps, app) => policyOf(deps, app) !== NOTHING;

// The claims with only the scopes this app may have.
export const limitClaims = (deps, claims) => {
  const { scopes } = policyOf(deps, claims.app);
  return { ...claims, scopes: claims.scopes.filter((s) => scopes.includes(s)) };
};

const listed = (list, name) => list === '*' || list.includes(name);
export const mayCall = (deps, app, connector) => listed(policyOf(deps, app).call, connector);
export const mayConnect = (deps, app, connector) => listed(policyOf(deps, app).connect, connector);
