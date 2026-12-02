// Upstream calls for OAuth connectors: MCP streamable HTTP JSON-RPC (initialize, notifications/initialized,
// tools/call). Answers may be JSON or an SSE stream ("data:" lines). The session id is kept. The token is
// only ever sent to the connector's own "mcp" URL, with redirects refused.

export const MCP_PROTOCOL = '2025-06-18';
// Each MCP request (initialize, initialized, tools/call) gets this long; past it the call is a 504 timeout, never a hang.
export const MCP_TIMEOUT_MS = 8000;

const isTimeout = (e) => !!e && (e.name === 'TimeoutError' || e.name === 'AbortError');

async function rpc(desc, fetchImpl, token, session, id, method, params) {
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
    r = await fetchImpl(desc.mcp, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
    });
  } catch (e) {
    if (isTimeout(e)) return { status: 504, session, msg: null, timeout: true };
    throw e;
  }
  const next = r.headers.get('mcp-session-id') || session;
  if (id == null || !r.ok) return { status: r.status, session: next, msg: null };

  let text;
  try {
    text = await r.text();
  } catch (e) {
    // A stalled body past the timeout is the upstream's timeout, not a bad answer.
    if (isTimeout(e)) return { status: 504, session: next, msg: null, timeout: true };
    // The body stream failed mid-read: no answer from upstream (runTool turns a missing msg into a 502).
    return { status: 502, session: next, msg: null };
  }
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
// Returns {status: 200, result} | {status: 401} | {status: 504, error} (a request timed out) | {status: 502, error}.
// Never returns the token.
export async function runTool(desc, fetchImpl, token, toolName, args) {
  let id = 0;
  const init = await rpc(desc, fetchImpl, token, null, ++id, 'initialize', {
    protocolVersion: MCP_PROTOCOL,
    capabilities: {},
    clientInfo: { name: 'flisk-connectors', version: '1' },
  });
  if (init.timeout) return { status: 504, error: 'upstream timeout' };
  if (!init.msg || !init.msg.result) {
    return init.status === 401 ? { status: 401 } : { status: 502, error: 'upstream initialize failed' };
  }
  const initialized = await rpc(desc, fetchImpl, token, init.session, null, 'notifications/initialized', {});
  if (initialized.timeout) return { status: 504, error: 'upstream timeout' };
  const call = await rpc(desc, fetchImpl, token, init.session, ++id, 'tools/call', {
    name: toolName,
    arguments: args || {},
  });
  if (call.status === 401) return { status: 401 };
  if (call.timeout) return { status: 504, error: 'upstream timeout' };
  if (!call.msg) return { status: 502, error: 'upstream gave no answer' };
  if (call.msg.error) {
    return { status: 502, error: String(call.msg.error.message || 'upstream error').slice(0, 200) };
  }
  return { status: 200, result: call.msg.result ?? null };
}

// The failure text of a tools/call result that the MCP server marks with isError: true (its first text part, at most 200
// characters), else null. runTool keeps such a result as 200 so a caller can read it; a caller that treats it as a failure
// (the gateway's MCP read, the thor adapter) answers 502 with this text.
export function toolFailure(result) {
  if (!result || result.isError !== true) return null;
  const part = Array.isArray(result.content) ? result.content.find((c) => c && c.type === 'text' && typeof c.text === 'string') : undefined;
  return (part ? part.text : 'upstream tool reported an error').slice(0, 200);
}
