// The thor adapter (Thor Admin, read only) with a stubbed MCP server: the three pass-through reads, the composed discover_store, and the
// refusals. The token is the user's own; the stub checks nothing else.
import { describe, expect, test } from 'bun:test';
import { call, DISCOVER_QUERY, jsonOf, projectSlugs } from '../../src/adapters/thor.js';

const MCP = 'https://mcp.thorcommerce.io/mcp';
const TOKEN = 'access-token-for-tests';

// A stub MCP server: handlers[tool](arguments) gives the tool's result. Records each tools/call.
function mcp(handlers, { refuse = false } = {}) {
  const tools = [];
  const fetch = async (url, init) => {
    if (String(url) !== MCP) throw new Error(`unexpected url ${url}`);
    if (refuse) return new Response('no', { status: 401 });
    const msg = JSON.parse(init.body);
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const headers = { 'content-type': 'application/json' };
    if (msg.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'stub', version: '1' } } }), { headers: { ...headers, 'mcp-session-id': 's1' } });
    }
    if (msg.method === 'tools/call') {
      tools.push({ name: msg.params.name, arguments: msg.params.arguments });
      const handler = handlers[msg.params.name];
      if (!handler) return new Response('unknown tool', { status: 500 });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: handler(msg.params.arguments) }), { headers });
    }
    return new Response('{}', { status: 200, headers });
  };
  return { fetch, tools };
}
const asText = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });

describe('the pass-through reads', () => {
  test('list_projects runs with the token and answers the MCP result unchanged', async () => {
    const result = asText([{ slug: 'acme-shop' }]);
    const s = mcp({ list_projects: () => result });
    expect(await call({ action: 'projects_list', args: {}, token: TOKEN, fetch: s.fetch })).toEqual(result);
    expect(s.tools).toEqual([{ name: 'list_projects', arguments: { operation: 'ListProjects' } }]);
  });

  test('admin_query passes its project and query through to query_graphql with the pinned operation', async () => {
    const s = mcp({ query_graphql: () => asText({ stores: { nodes: [] } }) });
    const args = { operation: 'AdminQuery', project: 'acme-shop', query: 'query X { stores { nodes { id } } }' };
    await call({ action: 'admin_query', args, token: TOKEN, fetch: s.fetch });
    expect(s.tools).toEqual([{ name: 'query_graphql', arguments: args }]);
  });

  test('admin_query forwards only project, query and variables: any other key is refused 400 and never sent', async () => {
    const s = mcp({ query_graphql: () => asText({ stores: { nodes: [] } }) });
    for (const args of [
      { project: 'acme-shop', query: 'query { a }', graphql: 'mutation { productCreate { id } }' },
      { project: 'acme-shop', Query: 'mutation { x }' },
      { project: 'acme-shop', query: 'query { a }', document: 'mutation { x }' },
    ]) {
      await expect(call({ action: 'admin_query', args, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.tools).toEqual([]);
  });

  test('admin_query sends operation AdminQuery, and only project, query and variables', async () => {
    const s = mcp({ query_graphql: () => asText({ stores: { nodes: [] } }) });
    const args = { project: 'acme-shop', query: 'query X { stores { nodes { id } } }', variables: { a: 1 } };
    await call({ action: 'admin_query', args, token: TOKEN, fetch: s.fetch });
    expect(s.tools).toEqual([{ name: 'query_graphql', arguments: { operation: 'AdminQuery', project: 'acme-shop', query: 'query X { stores { nodes { id } } }', variables: { a: 1 } } }]);
  });

  test('schema_describe passes through to describe_schema', async () => {
    const s = mcp({ describe_schema: () => asText({ types: [] }) });
    await call({ action: 'schema_describe', args: { operation: 'DescribeSchema', project: 'acme-shop' }, token: TOKEN, fetch: s.fetch });
    expect(s.tools[0].name).toBe('describe_schema');
  });

  test('an upstream error is a 502 and a refused token is a 401', async () => {
    const broken = mcp({ list_projects: () => ({ isError: true, content: [] }) });
    await expect(call({ action: 'projects_list', args: {}, token: TOKEN, fetch: async (u, i) => (JSON.parse(i.body).method === 'tools/call' ? new Response('x', { status: 500 }) : broken.fetch(u, i)) })).rejects.toMatchObject({ status: 502 });
    const refused = mcp({}, { refuse: true });
    await expect(call({ action: 'projects_list', args: {}, token: TOKEN, fetch: refused.fetch })).rejects.toMatchObject({ status: 401 });
  });
});

describe('discover_store', () => {
  const projects = () => ({ structuredContent: { projects: [{ slug: 'acme-shop' }, { slug: 'other-shop' }] } });
  const stores = () => asText({ stores: { nodes: [{ id: 'st_1', name: 'Main' }] }, priceChannels: { nodes: [{ id: 'pc_1', currencyCode: 'EUR', countryCodes: ['DE'] }] } });

  test('a known project answers its stores and price channels, from one fixed read-only query', async () => {
    const s = mcp({ list_projects: projects, query_graphql: stores });
    const out = await call({ action: 'discover_store', args: { project: 'acme-shop' }, token: TOKEN, fetch: s.fetch });
    expect(out.project).toBe('acme-shop');
    expect(out.data.stores.nodes[0].id).toBe('st_1');
    expect(s.tools.map((t) => t.name)).toEqual(['list_projects', 'query_graphql']);
    expect(s.tools[1].arguments).toEqual({ operation: 'AdminQuery', project: 'acme-shop', query: DISCOVER_QUERY });
    expect(DISCOVER_QUERY).not.toMatch(/mutation|subscription/i);
  });

  test('a project the organization cannot reach is refused 400, and no Admin query is run', async () => {
    const s = mcp({ list_projects: projects, query_graphql: stores });
    await expect(call({ action: 'discover_store', args: { project: 'not-mine' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.tools.map((t) => t.name)).toEqual(['list_projects']);
  });

  test('a project slug that is not a slug is refused 400 before any call', async () => {
    const s = mcp({ list_projects: projects });
    await expect(call({ action: 'discover_store', args: { project: '../x' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.tools.length).toBe(0);
  });

  test('an answer that is not JSON still comes back, as null data', async () => {
    const s = mcp({ list_projects: projects, query_graphql: () => ({ content: [{ type: 'text', text: 'plain' }] }) });
    expect((await call({ action: 'discover_store', args: { project: 'acme-shop' }, token: TOKEN, fetch: s.fetch })).data).toBeNull();
  });
});

describe('helpers and guards', () => {
  test('jsonOf reads structuredContent, then the JSON text, else null', () => {
    expect(jsonOf({ structuredContent: { a: 1 } })).toEqual({ a: 1 });
    expect(jsonOf(asText([1]))).toEqual([1]);
    expect(jsonOf({ content: [{ type: 'text', text: 'not json' }] })).toBeNull();
    expect(jsonOf(null)).toBeNull();
  });

  test('projectSlugs keeps only well-formed slugs from a list or an object', () => {
    expect(projectSlugs([{ slug: 'ok-1' }, { slug: 'Bad Slug' }, { name: 'x' }])).toEqual(['ok-1']);
    expect(projectSlugs({ nodes: [{ slug: 'n-1' }] })).toEqual(['n-1']);
    expect(projectSlugs({})).toEqual([]);
  });

  test('an unknown action and a missing token are refused 400', async () => {
    const s = mcp({});
    await expect(call({ action: 'delete_store', args: {}, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'projects_list', args: {}, token: null, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
  });
});

describe('a Thor tool that reports an error (isError) is a 502 upstream, not a successful read', () => {
  test('admin_query: Thor rejects the query, the caller gets a 502 carrying the Thor message', async () => {
    const s = mcp({ query_graphql: () => ({ isError: true, content: [{ type: 'text', text: 'Cannot query field "bogus" on type "Query".' }] }) });
    const args = { operation: 'AdminQuery', project: 'acme-shop', query: 'query { bogus }' };
    await expect(call({ action: 'admin_query', args, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('Cannot query field "bogus"'),
    });
  });

  test('projects_list: an isError answer is not returned as data', async () => {
    const s = mcp({ list_projects: () => ({ isError: true, content: [{ type: 'text', text: 'Organization not found' }] }) });
    await expect(call({ action: 'projects_list', args: {}, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 502 });
  });

  test('discover_store: a failed list_projects stops the composed read with a 502', async () => {
    const s = mcp({ list_projects: () => ({ isError: true, content: [{ type: 'text', text: 'boom' }] }) });
    await expect(call({ action: 'discover_store', args: { project: 'acme-shop' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 502 });
    expect(s.tools.map((t) => t.name)).toEqual(['list_projects']);
  });
});

describe('the GraphQL operation name is pinned by the catalog, not chosen by the caller', () => {
  test('admin_query: a caller operation other than AdminQuery is refused 400, and nothing upstream runs', async () => {
    const s = mcp({ query_graphql: () => asText({ ok: true }) });
    const args = { operation: 'ListProjects', project: 'shop-a', query: '{ x }' };
    await expect(call({ action: 'admin_query', args, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.tools.length).toBe(0);
  });

  test('admin_query: with no operation given, the pinned AdminQuery is sent upstream', async () => {
    const s = mcp({ query_graphql: () => asText({ ok: true }) });
    await call({ action: 'admin_query', args: { project: 'shop-a', query: '{ x }' }, token: TOKEN, fetch: s.fetch });
    expect(s.tools).toEqual([{ name: 'query_graphql', arguments: { operation: 'AdminQuery', project: 'shop-a', query: '{ x }' } }]);
  });

  test('admin_query: variables must be a plain object; anything else is refused 400 and nothing upstream runs', async () => {
    for (const variables of ['str', 42, null, [1, 2], true]) {
      const s = mcp({ query_graphql: () => asText({ ok: true }) });
      const args = { project: 'shop-a', query: '{ x }', variables };
      await expect(call({ action: 'admin_query', args, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
      expect(s.tools.length).toBe(0);
    }
  });

  test('projects_list: a caller operation is refused, and the pinned ListProjects is sent', async () => {
    const s = mcp({ list_projects: () => asText([]) });
    await expect(call({ action: 'projects_list', args: { operation: 'DescribeSchema' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.tools.length).toBe(0);
    await call({ action: 'projects_list', args: {}, token: TOKEN, fetch: s.fetch });
    expect(s.tools).toEqual([{ name: 'list_projects', arguments: { operation: 'ListProjects' } }]);
  });
  test('projects_list and schema_describe forward only their catalog input keys: an extra key (Query) is refused 400 and never sent', async () => {
    const s = mcp({ list_projects: () => asText([]), describe_schema: () => asText({ types: [] }) });
    await expect(call({ action: 'projects_list', args: { Query: 'mutation { productCreate { id } }' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'schema_describe', args: { project: 'shop', Query: 'mutation { productCreate { id } }' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.tools).toEqual([]);
    await call({ action: 'schema_describe', args: { project: 'shop', type: 'Product' }, token: TOKEN, fetch: s.fetch });
    expect(s.tools).toEqual([{ name: 'describe_schema', arguments: { operation: 'DescribeSchema', project: 'shop', type: 'Product' } }]);
  });
});
