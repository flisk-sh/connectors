// Upstream calls for OAuth connectors: MCP streamable HTTP JSON-RPC (initialize, notifications/initialized,
// tools/call). Answers may be JSON or an SSE stream ("data:" lines). The session id is kept. The token is
// only ever sent to the connector's own "mcp" URL, with redirects refused.

export const MCP_PROTOCOL = '2025-06-18';
// The whole MCP run (initialize, notifications/initialized, tools/call) gets this long in total. Past it the caller gets a 504, never a hang.
export const RUN_TOOL_TIMEOUT_MS = 12000;
// The most answer bytes one upstream reply may have. A larger answer is refused with a 502, never read whole or truncated.
export const UPSTREAM_ANSWER_LIMIT = 1024 * 1024;

import { readCappedText } from './http.js';

// Settles like promise, but rejects as soon as signal aborts, even when the fetch behind promise ignores the signal.
export function withDeadline(signal, promise) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      promise.catch(() => {});
      reject(signal.reason);
      return;
    }
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

const UNREACHABLE = { status: 502, error: 'upstream unreachable' };

// One JSON-RPC exchange. {timedOut: true} when the signal aborted before upstream answered; {unreachable: true} when the
// fetch itself rejected (a network failure such as a socket reset), so the caller answers 502 instead of throwing.
async function rpc(desc, fetchImpl, token, session, id, method, params, signal) {
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': MCP_PROTOCOL,
  };
  if (session) headers['mcp-session-id'] = session;
  const payload = id == null ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params };
  let r;
  try {
    r = await withDeadline(signal, fetchImpl(desc.mcp, { method: 'POST', headers, body: JSON.stringify(payload), redirect: 'manual', signal }));
  } catch (e) {
    if (signal.aborted) return { timedOut: true, session, msg: null };
    return { unreachable: true, session, msg: null };
  }
  const next = r.headers.get('mcp-session-id') || session;
  if (id == null || !r.ok) return { status: r.status, session: next, msg: null };

  let text;
  try {
    text = await withDeadline(signal, readCappedText(r, UPSTREAM_ANSWER_LIMIT));
  } catch {
    // The body stream failed or stalled mid-read: no answer from upstream (runTool turns a missing msg into a 502, or a 504 past the deadline).
    if (signal.aborted) return { timedOut: true, session: next, msg: null };
    return { status: 502, session: next, msg: null };
  }
  // An answer over the cap is no answer: runTool reports it as too large.
  if (text === null) return { status: 502, session: next, msg: null, tooLarge: true };
  let msg = null;
  if ((r.headers.get('content-type') || '').includes('text/event-stream')) {
    for (const line of text.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const m = JSON.parse(line.slice(5).trim());
        if (m && m.id === id) msg = m;
      } catch {
        // ignore a non-JSON event
      }
    }
  } else if (text) {
    try {
      msg = JSON.parse(text);
    } catch {
      msg = null;
    }
  }
  return { status: r.status, session: next, msg };
}

// Runs one tool on the connector's MCP server. The caller passes only the tool name of an allowed action.
// Returns {status: 200, result} | {status: 401} | {status: 502, error}. Never returns the token.
export async function runTool(desc, fetchImpl, token, toolName, args, { timeoutMs = RUN_TOOL_TIMEOUT_MS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = { status: 504, error: 'upstream timeout' };
  let id = 0;
  const init = await rpc(desc, fetchImpl, token, null, ++id, 'initialize', {
    protocolVersion: MCP_PROTOCOL,
    capabilities: {},
    clientInfo: { name: 'flisk-connectors', version: '1' },
  }, signal);
  if (init.timedOut) return timedOut;
  if (init.unreachable) return UNREACHABLE;
  if (!init.msg || !init.msg.result) {
    return init.status === 401 ? { status: 401 } : { status: 502, error: 'upstream initialize failed' };
  }
  const ack = await rpc(desc, fetchImpl, token, init.session, null, 'notifications/initialized', {}, signal);
  if (ack.timedOut) return timedOut;
  if (ack.unreachable) return UNREACHABLE;
  const call = await rpc(desc, fetchImpl, token, init.session, ++id, 'tools/call', {
    name: toolName,
    arguments: args || {},
  }, signal);
  if (call.timedOut) return timedOut;
  if (call.unreachable) return UNREACHABLE;
  if (call.status === 401) return { status: 401 };
  if (call.tooLarge) return { status: 502, error: 'upstream answer too large' };
  if (!call.msg) return { status: 502, error: 'upstream gave no answer' };
  // The provider's own JSON-RPC error text is not passed on: it is provider-controlled and would reach a model without the untrusted marker.
  if (call.msg.error) return { status: 502, error: 'upstream error' };
  return { status: 200, result: redactFailure(call.msg.result ?? null, token) };
}

// Replaces every occurrence of the caller's token in upstream text with [redacted], so an echoed token never reaches a caller.
function redact(text, token) {
  if (!token) return text;
  return text.split(token).join('[redacted]');
}

// A tools/call result the server marks isError carries its failure text in its text parts; those parts are redacted. Other results pass unchanged.
function redactFailure(result, token) {
  if (!result || result.isError !== true || !token || !Array.isArray(result.content)) return result;
  const content = result.content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? { ...c, text: redact(c.text, token) } : c));
  return { ...result, content };
}

// The failure text of a tools/call result that the MCP server marks with isError: true (its first text part, at most 200
// characters), else null. runTool keeps such a result as 200 so a caller can read it; a caller that treats it as a failure
// (the gateway's MCP read, the thor adapter) answers 502 with this text.
export function toolFailure(result) {
  if (!result || result.isError !== true) return null;
  const part = Array.isArray(result.content) ? result.content.find((c) => c && c.type === 'text' && typeof c.text === 'string') : undefined;
  return (part ? part.text : 'upstream tool reported an error').slice(0, 200);
}
