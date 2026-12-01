// The gateway: POST /api/call, POST /api/pending/<id>/approve, and POST /mcp (three tools).
// Every answer is wrapped as {"untrusted": true, "source": "<connector>", "data": ...} when it carries upstream data.
// Read actions run now. Write and spend actions only create a pending row; a human-approved call runs them once.

import { encodeUtf8, bytesToB64url } from './base64url.js';
import { ConnectionError, accessToken } from './oauth.js';
import { runTool } from './upstream.js';
import { listConnections } from './connections.js';
import { json, NO_STORE } from './http.js';
import { markNeedsReconnect, vaultKey } from './vault.js';

export const PENDING_TTL_SECONDS = 600;
const MUTATION = /\b(mutation|subscription)\b/i;
const ACCESS_SCOPES = { read: 'read', write: 'write', spend: 'spend' };

export const wrap = (source, data) => ({ untrusted: true, source, data });

// Stable JSON (sorted keys) so the args hash is the same however the caller ordered them.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encodeUtf8(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// True when any string inside args contains the words mutation or subscription (read actions only).
function mentionsMutation(value) {
  if (typeof value === 'string') return MUTATION.test(value);
  if (Array.isArray(value)) return value.some(mentionsMutation);
  if (value && typeof value === 'object') return Object.values(value).some(mentionsMutation);
  return false;
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Runs an upstream read with the connector's token, refreshing once when upstream answers 401.
async function readUpstream(ctx, desc, cap, login, args) {
  let token = await accessToken(ctx, desc, login);
  let out = await runTool(desc, ctx.deps.fetch, token, cap.mcpTool, args);
  if (out.status === 401) {
    token = await accessToken(ctx, desc, login, { force: true });
    out = await runTool(desc, ctx.deps.fetch, token, cap.mcpTool, args);
  }
  if (out.status === 401) {
    await markNeedsReconnect(ctx.db, login, desc.name, 'upstream rejected the token', ctx.deps.now());
    throw new ConnectionError('needs_reconnect');
  }
  return out;
}

const refusedBody = (reason) => ({ status: 409, body: { error: reason } });

// The one path for every action, used by /api/call and by the MCP "call" tool.
// claims: {login, app, scopes}. Returns {status, body}.
export async function runCall(ctx, claims, connector, action, args) {
  const { catalog, db, env, deps } = ctx;
  const desc = catalog.get(connector);
  if (!desc) return { status: 404, body: { error: 'unknown_connector' } };
  const cap = catalog.capability(connector, action);
  if (!cap) return { status: 404, body: { error: 'unknown_action' } };
  if (cap.returnsSecret === true) return { status: 403, body: { error: 'secret_action' } };

  const scope = ACCESS_SCOPES[cap.access];
  if (!scope) return { status: 403, body: { error: 'access' } };
  if (!claims.scopes.includes(scope)) return { status: 403, body: { error: 'scope' } };

  const input = args === undefined || args === null ? {} : args;
  if (!isPlainObject(input)) return { status: 400, body: { error: 'args' } };

  vaultKey(env); // a missing VAULT_KEY is 503 for every call, never an empty key
  // Platform and no-auth connectors need their adapters, which are not wired yet.
  if (desc.kind !== 'oauth' || !cap.mcpTool) return { status: 501, body: { error: 'not wired yet' } };

  if (cap.access === 'read') {
    if (mentionsMutation(input)) return { status: 400, body: { error: 'mutation_refused' } };
    try {
      const out = await readUpstream(ctx, desc, cap, claims.login, input);
      if (out.error) return { status: 502, body: { error: 'upstream', message: out.error } };
      return { status: 200, body: { result: wrap(connector, out.result) } };
    } catch (err) {
      if (err instanceof ConnectionError) return refusedBody(err.reason);
      throw err;
    }
  }

  // write / spend: a pending row; a person approves it once.
  const id = bytesToB64url(crypto.getRandomValues(new Uint8Array(18)));
  const argsJson = canonicalJson(input);
  const argsHash = await sha256Hex(argsJson);
  await db
    .prepare(
      'INSERT INTO pending (id, login, app, connector, action, args_json, args_hash, created, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(id, claims.login, claims.app, connector, action, argsJson, argsHash, deps.now(), 'waiting')
    .run();
  return { status: 202, body: { pending: { id, connector, action, args: input } } };
}

// POST /api/pending/<id>/approve: runs the stored call once. Expired (>10 min) or used: 410.
export async function approvePending(ctx, claims, id) {
  const { db, catalog, deps } = ctx;
  const row = await db.prepare('SELECT * FROM pending WHERE id = ? AND login = ?').bind(id, claims.login).first();
  if (!row) return { status: 404, body: { error: 'not_found' } };
  const now = deps.now();
  if (row.status !== 'waiting' || now - row.created > PENDING_TTL_SECONDS) {
    if (row.status === 'waiting') {
      await db.prepare("UPDATE pending SET status = 'expired' WHERE id = ? AND status = 'waiting'").bind(id).run();
    }
    return { status: 410, body: { error: 'expired_or_used' } };
  }
  // Single use: only the caller that flips waiting -> running runs the call.
  const claimed = await db
    .prepare("UPDATE pending SET status = 'running' WHERE id = ? AND login = ? AND status = 'waiting'")
    .bind(id, claims.login)
    .run();
  const changed = claimed && claimed.meta ? claimed.meta.changes : (claimed && claimed.changes) || 0;
  if (changed !== 1) return { status: 410, body: { error: 'expired_or_used' } };

  if ((await sha256Hex(row.args_json)) !== row.args_hash) {
    await db.prepare("UPDATE pending SET status = 'failed' WHERE id = ?").bind(id).run();
    return { status: 409, body: { error: 'args_hash' } };
  }
  const desc = catalog.get(row.connector);
  const cap = catalog.capability(row.connector, row.action);
  if (!desc || !cap || desc.kind !== 'oauth' || !cap.mcpTool) {
    await db.prepare("UPDATE pending SET status = 'failed' WHERE id = ?").bind(id).run();
    return { status: 501, body: { error: 'not wired yet' } };
  }
  try {
    const out = await readUpstream(ctx, desc, cap, row.login, JSON.parse(row.args_json));
    if (out.error) {
      await db.prepare("UPDATE pending SET status = 'failed' WHERE id = ?").bind(id).run();
      return { status: 502, body: { error: 'upstream', message: out.error } };
    }
    await db.prepare("UPDATE pending SET status = 'done' WHERE id = ?").bind(id).run();
    return { status: 200, body: { result: wrap(row.connector, out.result) } };
  } catch (err) {
    await db.prepare("UPDATE pending SET status = 'failed' WHERE id = ?").bind(id).run();
    if (err instanceof ConnectionError) return refusedBody(err.reason);
    throw err;
  }
}

// ---- MCP endpoint: exactly three tools ----

export const MCP_TOOLS = [
  {
    name: 'list_connections',
    description: 'Lists every connector with its kind, title, status and number of actions for this user.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'describe',
    description: 'Describes one connector: its actions with their access level and inputs. Secret actions are not listed.',
    inputSchema: {
      type: 'object',
      properties: { connector: { type: 'string' } },
      required: ['connector'],
      additionalProperties: false,
    },
  },
  {
    name: 'call',
    description: 'Runs one action of a connector. Read actions answer now; write and spend actions answer 202 with a pending id.',
    inputSchema: {
      type: 'object',
      properties: {
        connector: { type: 'string' },
        action: { type: 'string' },
        args: { type: 'object' },
      },
      required: ['connector', 'action'],
      additionalProperties: false,
    },
  },
];

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function toolCall(ctx, claims, name, args) {
  const { catalog } = ctx;
  if (name === 'list_connections') {
    return { status: 200, body: { connections: await listConnections(ctx.db, claims.login, catalog) } };
  }
  if (name === 'describe') {
    const desc = catalog.get(args.connector);
    if (!desc) return { status: 404, body: { error: 'unknown_connector' } };
    return {
      status: 200,
      body: {
        name: desc.name,
        kind: desc.kind,
        title: desc.title || desc.service || desc.name,
        actions: (Array.isArray(desc.capabilities) ? desc.capabilities : [])
          .filter((c) => c.returnsSecret !== true)
          .map(({ id, title, does, access, input }) => ({ id, title, does, access, input: input || {} })),
      },
    };
  }
  return runCall(ctx, claims, args.connector, args.action, args.args);
}

async function oneMessage(ctx, claims, msg) {
  if (!isPlainObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(msg && msg.id, -32600, 'invalid request');
  }
  if (msg.id === undefined) return null; // notification: no answer
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'flisk-connectors', version: '1' },
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  if (method === 'tools/call') {
    const name = params && params.name;
    if (!MCP_TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, 'unknown tool');
    const args = isPlainObject(params.arguments) ? params.arguments : {};
    const out = await toolCall(ctx, claims, name, args);
    return {
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: JSON.stringify(out.body) }], isError: out.status >= 400 },
    };
  }
  return rpcError(id, -32601, 'method not found');
}

export async function handleMcp(req, ctx, claims) {
  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, rpcError(null, -32700, 'parse error'));
  }
  const batch = Array.isArray(body);
  const replies = [];
  for (const msg of batch ? body : [body]) {
    const reply = await oneMessage(ctx, claims, msg);
    if (reply) replies.push(reply);
  }
  if (replies.length === 0) return new Response(null, { status: 202, headers: { 'cache-control': NO_STORE } });
  return json(200, batch ? replies : replies[0]);
}
