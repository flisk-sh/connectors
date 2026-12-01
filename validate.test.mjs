import { test } from 'node:test';
import assert from 'node:assert/strict';
import { problems } from './validate.mjs';

const good = { service: 'x', origin: 'https://x.flisk.si', auth: 'none', capabilities: [{ id: 'a', title: 'A', does: 'Reads.', access: 'read', http: 'GET /a' }] };
const withAction = (change) => ({ ...good, capabilities: [{ ...good.capabilities[0], ...change }] });

test('a good file has no problems', () => assert.deepEqual(problems('x.json', good), []));
test('an action without access is refused', () => assert.equal(problems('x.json', withAction({ access: undefined })).length, 1));
test('a read action that changes things is refused', () => assert.equal(problems('x.json', withAction({ http: 'DELETE /a' })).length, 1));
test('an unknown auth is refused', () => assert.equal(problems('x.json', { ...good, auth: 'magic' }).length, 1));
test('a wrong file name is refused', () => assert.equal(problems('y.json', good).length, 1));
test('a GraphQL read may POST when it says so', () => assert.deepEqual(problems('x.json', withAction({ http: 'POST /graphql', graphql: true })), []));
test('a read that POSTs without graphql is refused', () => assert.equal(problems('x.json', withAction({ http: 'POST /a' })).length, 1));
test('linear-oauth is a known auth', () => assert.deepEqual(problems('x.json', { ...good, auth: 'linear-oauth' }), []));
const gql = (change) => withAction({ http: 'POST /g', graphql: true, input: { operation: 'ProductGrid' }, ...change });
test('a write may POST with graphql: true', () => assert.deepEqual(problems('x.json', gql({ access: 'write', input: { operation: 'CartCreate' } })), []));
test('a mutation labelled read is refused', () => assert.equal(problems('x.json', gql({ input: { operation: 'CartAddLine' } })).length, 1));
test('a commerce GraphQL read without an operation is refused', () => assert.equal(problems('commerce.json', { ...good, service: 'commerce', capabilities: [{ ...good.capabilities[0], http: 'POST /g', graphql: true, input: {} }] }).length, 1));
test('graphql: true on a GET is refused', () => assert.equal(problems('x.json', withAction({ graphql: true })).length, 1));
test('login.flisk.si auth needs connect', () => {
  assert.equal(problems('x.json', { ...good, auth: 'login.flisk.si' }).length, 1);
  assert.deepEqual(problems('x.json', { ...good, auth: 'login.flisk.si', connect: 'x' }), []);
});
const shop = (change) => ({ ...good, service: 'commerce', capabilities: [{ ...good.capabilities[0], ...change }] });
test('commerce refuses a pay or order action', () => {
  assert.equal(problems('commerce.json', shop({ id: 'order_create' })).length, 1);
  assert.equal(problems('commerce.json', shop({ id: 'pay_cart' })).length, 1);
});
test('commerce refuses a price in an input', () => {
  assert.equal(problems('commerce.json', shop({ input: { price: 'x' } })).length, 1);
  assert.equal(problems('commerce.json', shop({ input: { total: 'x' } })).length, 1);
});
test('a POST read needs graphql: true, a GET read does not', () => {
  assert.deepEqual(problems('x.json', withAction({ http: 'POST /storefront/graphql', graphql: true })), []);
  assert.equal(problems('x.json', withAction({ http: 'POST /storefront/graphql' })).length, 1);
  assert.deepEqual(problems('x.json', withAction({ http: 'GET /categories' })), []);
});

// Login-run OAuth connectors (thor): the flow's addresses live here, never a secret, and every read names its MCP tool.
import { readFileSync } from 'node:fs';
const thor = JSON.parse(readFileSync(new URL('connectors/thor.json', import.meta.url), 'utf8'));
test('thor is valid', () => assert.deepEqual(problems('thor.json', thor), []));
test('an oauth block with a secret is refused', () => assert.ok(problems('thor.json', { ...thor, oauth: { ...thor.oauth, client_secret: 'x' } }).some((p) => /secret/.test(p))));
test('an oauth block without PKCE is refused', () => assert.ok(problems('thor.json', { ...thor, oauth: { ...thor.oauth, pkce: undefined } }).some((p) => /pkce/.test(p))));
test('a read without its mcpTool is refused', () => assert.ok(problems('thor.json', { ...thor, capabilities: [{ ...thor.capabilities[0], mcpTool: undefined }] }).some((p) => /mcpTool/.test(p))));
test('thor has no write tool', () => assert.ok(thor.capabilities.every((c) => c.access === 'read' && c.mcpTool !== 'mutate_graphql')));
