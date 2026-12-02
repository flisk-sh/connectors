// Thor Commerce Admin (connectors/thor.json, the merchant's read-only admin grant), with one composed action (ADR 0106).
// The three MCP reads pass through unchanged (list_projects, describe_schema, query_graphql), so the gateway's MCP path and this adapter
// answer the same. discover_store composes them: it checks the project is one the approved organization can reach, then reads its stores
// and price channels with one fixed read-only Admin query, so a shop owner can pick the store id, price channel, country and currency.
// The token is the user's access token from the vault (refreshed by the gateway); it is never returned or logged.
import { CATALOG } from '../catalog.generated.js';
import { runTool, toolFailure } from '../upstream.js';

const desc = CATALOG.thor;
const PASS_THROUGH = { projects_list: 'list_projects', schema_describe: 'describe_schema' };
// The only args admin_query forwards. The query is the one caller-written GraphQL document, and the gateway's mutation check
// scans the query key. The operation is pinned to AdminQuery. Any other key (graphql, Query, document, ...) could carry a
// document the gateway does not scan, so it is refused here rather than forwarded.
const ADMIN_QUERY_KEYS = new Set(['project', 'query', 'variables', 'operation']);

export function adminQueryArgs(input) {
  for (const key of Object.keys(input)) {
    if (!ADMIN_QUERY_KEYS.has(key)) throw bad(`admin_query takes project, query and variables; ${key} is not one of them`);
  }
  if (input.query !== undefined && typeof input.query !== 'string') throw bad('query must be a GraphQL document string');
  if (input.variables !== undefined && (typeof input.variables !== 'object' || input.variables === null || Array.isArray(input.variables))) {
    throw bad('variables must be an object');
  }
  const out = { operation: 'AdminQuery', project: input.project, query: input.query };
  if (input.variables !== undefined) out.variables = input.variables;
  return out;
}
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// Read-only: the words "mutation" and "subscription" are refused by the gateway for every read, and this query uses neither.
export const DISCOVER_QUERY = 'query DiscoverStore { stores { nodes { id name } } priceChannels { nodes { id name currencyCode countryCodes } } }';

// One MCP tools/call. A refused token is 401 (the gateway refreshes once, then asks for a reconnect); anything else upstream is 502,
// including a tool that answers isError (Thor rejected the call), which carries Thor's own message.
async function mcp(fetchImpl, token, tool, args) {
  const out = await runTool(desc, fetchImpl, token, tool, args);
  if (out.status === 401) throw Object.assign(new Error('upstream rejected the token'), { status: 401 });
  // A run that ran out of its deadline is a 504 (the caller says it timed out), not a bad answer.
  if (out.status === 504) throw Object.assign(new Error('upstream timeout'), { status: 504 });
  if (out.status !== 200) throw Object.assign(new Error(out.error || `upstream HTTP ${out.status}`), { status: 502 });
  const failure = toolFailure(out.result);
  if (failure !== null) throw Object.assign(new Error(failure), { status: 502 });
  return out.result;
}

// The JSON an MCP tool answered with: its structuredContent, else the JSON text of its first text part, else null.
export function jsonOf(result) {
  if (result && result.structuredContent !== undefined) return result.structuredContent;
  const text = result && Array.isArray(result.content) ? result.content.find((c) => c && c.type === 'text')?.text : undefined;
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The project slugs list_projects answered with (a list, or an object with projects or nodes).
export function projectSlugs(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.projects) ? data.projects : Array.isArray(data?.nodes) ? data.nodes : [];
  return list.map((p) => p && p.slug).filter((s) => typeof s === 'string' && SLUG.test(s));
}

async function discoverStore(fetchImpl, token, input) {
  const project = input.project;
  if (typeof project !== 'string' || !SLUG.test(project)) throw bad('project must be the Thor project slug from projects_list');
  const known = projectSlugs(jsonOf(await mcp(fetchImpl, token, 'list_projects', {})));
  if (!known.includes(project)) throw bad('that project is not one the connected organization can reach');
  const result = await mcp(fetchImpl, token, 'query_graphql', { operation: 'AdminQuery', project, query: DISCOVER_QUERY });
  return { project, data: jsonOf(result) };
}

// The GraphQL operation a pass-through read runs is the one its catalog capability pins (input.operation, ADR 0004). The caller may
// repeat it, never change it: any other value is refused 400 before the upstream call, and the pinned value is what goes upstream.
function pinnedArgs(action, input) {
  const cap = (Array.isArray(desc.capabilities) ? desc.capabilities : []).find((c) => c.id === action);
  const pinned = cap && cap.input ? cap.input.operation : undefined;
  if (typeof pinned !== 'string') return input;
  // The pass-through reads forward only the keys their catalog input names (same rule as admin_query): an unnamed key such as
  // Query is never sent upstream, because the gateway's mutation check does not scan it.
  const allowed = new Set(Object.keys(cap.input));
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw bad(`${key} is not an input of ${action}`);
  }
  if (input.operation !== undefined && input.operation !== pinned) throw bad(`operation is fixed to ${pinned} for ${action}`);
  return { ...input, operation: pinned };
}

export async function call({ action, args, token, fetch: fetchImpl }) {
  const input = args && typeof args === 'object' ? args : {};
  if (!token) throw bad('This connection has no token.');
  if (action === 'admin_query') return mcp(fetchImpl, token, 'query_graphql', adminQueryArgs(pinnedArgs(action, input)));
  if (action in PASS_THROUGH) return mcp(fetchImpl, token, PASS_THROUGH[action], pinnedArgs(action, input));
  if (action === 'discover_store') return discoverStore(fetchImpl, token, input);
  throw bad(`unknown thor action: ${action}`);
}
