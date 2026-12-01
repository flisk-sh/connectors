// Shared test helpers: the fixture catalog, a stubbed upstream (token endpoint + MCP server), and a request helper.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeD1 } from './fake-d1.js';
import { createCatalog } from '../src/catalog.js';
import { signAppToken } from '../src/app-token.js';
import { handle } from '../src/index.js';

export const NOW = 1_800_000_000;
export const URL_BASE = 'https://connectors.flisk.si';
export const SECRETS = { chat: 'chat-secret-value', account: 'account-secret-value' };
export const ENV = { VAULT_KEY: 'vault-key-for-tests-0123456789', APP_SECRETS: JSON.stringify(SECRETS) };

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const source = {};
for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith('.json'))) {
  source[f.slice(0, -5)] = JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'));
}
// The one OAuth fixture: its catalog name and description, read generically.
export const [NAME, DESC] = Object.entries(source)[0];

// A catalog with the fixture plus a write action, a secret action and a platform connector.
export function testCatalog() {
  const writeAction = {
    id: 'items_remove',
    title: 'Remove an item',
    does: 'Removes one item.',
    access: 'write',
    http: 'POST /write',
    mcpTool: 'remove_item',
    input: {},
  };
  const secretAction = { id: 'key_reveal', title: 'Reveal', does: 'x', access: 'read', http: 'POST /r', mcpTool: 'reveal', returnsSecret: true, input: {} };
  return createCatalog({
    ...source,
    [NAME]: { ...DESC, capabilities: [...DESC.capabilities, writeAction, secretAction] },
    fleet: {
      service: 'fleet',
      auth: 'fleet-key',
      origin: 'https://fleet.example',
      capabilities: [{ id: 'pod', title: 'Pod', does: 'x', access: 'spend', http: 'POST /pods', input: {} }],
    },
    maps: {
      service: 'maps',
      auth: 'none',
      origin: 'https://maps.example',
      capabilities: [{ id: 'places', title: 'Places', does: 'x', access: 'read', http: 'GET /places', input: {} }],
    },
  });
}

export const token = (over = {}, secret = SECRETS.chat) =>
  signAppToken({ app: 'chat', login: 'alice', exp: NOW + 60, scopes: ['read', 'manage'], ...over }, secret);

// A stubbed upstream: the provider token endpoint and the connector's MCP server.
// opts.accepted: tokens the MCP server accepts (others get 401); opts.sse: answer tools/call as an event stream.
export function createUpstream(opts = {}) {
  const state = {
    calls: [],
    toolCalls: [],
    accepted: opts.accepted ? new Set(opts.accepted) : null,
    tokenReplies: [...(opts.tokenReplies || [])],
    sse: !!opts.sse,
  };
  const toolResult = opts.toolResult || (() => ({ content: [{ type: 'text', text: 'ok' }], items: [{ id: 1, name: 'Alpha' }] }));

  const fetch = async (url, init = {}) => {
    const u = String(url);
    state.calls.push({ url: u, init });
    if (u === DESC.oauth.token) {
      const reply = state.tokenReplies.shift() || {
        status: 200,
        body: { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 },
      };
      return new Response(JSON.stringify(reply.body), { status: reply.status || 200, headers: { 'content-type': 'application/json' } });
    }
    if (u === DESC.mcp) {
      const token = String((init.headers || {}).authorization || '').replace(/^Bearer /, '');
      if (state.accepted && !state.accepted.has(token)) return new Response('unauthorized', { status: 401 });
      const msg = JSON.parse(init.body);
      if (msg.id === undefined) return new Response(null, { status: 202 });
      const answer = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
      if (msg.method === 'initialize') {
        return new Response(JSON.stringify(answer({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'stub', version: '1' } })), {
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'session-1' },
        });
      }
      if (msg.method === 'tools/call') {
        state.toolCalls.push(msg.params);
        const out = answer(toolResult(msg.params));
        if (state.sse) {
          return new Response(`event: message\ndata: ${JSON.stringify(out)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
        }
        return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify(answer({})), { headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`unexpected upstream call: ${u}`);
  };
  return { fetch, state };
}

// Fresh D1 with the migration applied, plus the request helper bound to a deps object.
export function harness(deps = {}) {
  const db = createFakeD1();
  const base = { now: () => NOW, catalog: testCatalog(), fetch: () => Promise.reject(new Error('no network')), ...deps };
  const send = (req, env = ENV) => handle(req, { ...env, DB: db }, base);
  const get = (path, { auth, headers = {}, env } = {}) => {
    const h = { ...headers };
    if (auth !== undefined) h.Authorization = auth;
    return send(new Request(URL_BASE + path, { method: 'GET', headers: h }), env);
  };
  const post = (path, body, { auth, headers = {}, env } = {}) => {
    const h = { 'content-type': 'application/json', ...headers };
    if (auth !== undefined) h.Authorization = auth;
    return send(new Request(URL_BASE + path, { method: 'POST', headers: h, body: JSON.stringify(body) }), env);
  };
  return { db, deps: base, send, get, post };
}

export const appAuth = async (scopes, over = {}) => `App ${await token({ scopes, ...over })}`;
