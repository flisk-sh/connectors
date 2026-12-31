// An action that is one tool of a public Flisk MCP server, with no key and no user grant (ADR 0178). The service binding carries the
// call: a Worker on the same zone cannot fetch the address. The text is the service's own answer about the caller's input.
import { mcpCall } from './adapters/maps.js';

export async function toolAnswer({ binding, fetch, base, tool, args, timeoutMs }) {
  const send = binding && typeof binding.fetch === 'function' ? (url, init) => binding.fetch(url, init) : fetch;
  const out = await mcpCall(send, base, tool, args, timeoutMs);
  if (out.notice) return { notice: out.notice };
  return { text: out.text };
}
