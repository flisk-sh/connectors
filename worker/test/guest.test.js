// Guests (anon-<hex> logins, ADR 0006): a chat visitor who is not signed in may only run reads of kind none connectors.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { DESC, NAME, URL_BASE, appAuth, harness, token } from './support.js';

const GUEST = { login: 'anon-0123456789abcdef' };
const guest = (scopes) => appAuth(scopes, GUEST);

// One oauth connector (the fixture), one kind none connector with a read and a write, one platform connector.
function guestCatalog() {
  return createCatalog({
    [NAME]: DESC,
    wxguest: {
      service: 'wxguest',
      auth: 'none',
      capabilities: [
        { id: 'forecast', title: 'Forecast', does: 'Reads a forecast.', access: 'read', http: 'GET https://wx.example.test/forecast?place={place}', input: {} },
        { id: 'note_post', title: 'Post', does: 'Writes a note.', access: 'write', http: 'POST https://wx.example.test/note', input: {} },
      ],
    },
    fleet: {
      service: 'fleet',
      auth: 'fleet-key',
      capabilities: [{ id: 'pod', title: 'Pod', does: 'Spends.', access: 'spend', http: 'POST /pods', input: {} }],
    },
  });
}

function wxFetch(seen) {
  return async (url) => {
    seen.push(String(url));
    return new Response(JSON.stringify({ celsius: 12 }), { headers: { 'content-type': 'application/json' } });
  };
}

const parseMcp = async (res) => JSON.parse((await res.json()).result.content[0].text);
const mcp = (h, auth, name, args) =>
  h.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { auth });

describe('guest reads and refusals on /api/call', () => {
  test('a guest may read a kind none connector; the answer is wrapped as untrusted data', async () => {
    const seen = [];
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch(seen) });
    const res = await h.post('/api/call', { connector: 'wxguest', action: 'forecast', args: { place: 'Bled' } }, { auth: await guest(['read']) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { untrusted: true, source: 'wxguest', data: { celsius: 12 } } });
    expect(seen).toEqual(['https://wx.example.test/forecast?place=Bled']);
  });

  test('a guest read of an oauth connector is 403 sign in and nothing is sent upstream', async () => {
    const seen = [];
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch(seen) });
    const res = await h.post('/api/call', { connector: NAME, action: 'items_list', args: {} }, { auth: await guest(['read']) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'sign in' });
    expect(seen).toEqual([]);
  });

  test('a guest write on a kind none connector is 403 sign in, with or without the write scope', async () => {
    const seen = [];
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch(seen) });
    for (const scopes of [['read'], ['read', 'write']]) {
      const res = await h.post('/api/call', { connector: 'wxguest', action: 'note_post', args: { text: 'hi' } }, { auth: await guest(scopes) });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'sign in' });
    }
    expect(seen).toEqual([]);
  });

  test('a guest spend on a platform connector is 403 sign in', async () => {
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch([]) });
    const res = await h.post('/api/call', { connector: 'fleet', action: 'pod', args: {} }, { auth: await guest(['read', 'spend']) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'sign in' });
  });

  test('a guest is refused the approve and manage routes with 403 sign in', async () => {
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch([]) });
    const approve = await h.post('/api/pending/abc123/approve', {}, { auth: await guest(['read', 'approve']) });
    expect(approve.status).toBe(403);
    expect(await approve.json()).toEqual({ error: 'sign in' });
    const revoke = await h.post('/api/revoke-all', {}, { auth: await guest(['read', 'manage']) });
    expect(revoke.status).toBe(403);
    expect(await revoke.json()).toEqual({ error: 'sign in' });
  });

  test('a guest cannot start a connect: POST /connect/<oauth>/start is 403 sign in', async () => {
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch([]) });
    const form = new FormData();
    form.set('t', await token({ ...GUEST, scopes: ['read', 'manage'] }));
    form.set('return', 'https://chat.flisk.si/done');
    const res = await h.send(new Request(`${URL_BASE}/connect/${NAME}/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'sign in' });
  });

  test('a guest with an unknown connector still gets 404, and a signed-in user is unaffected', async () => {
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch([]) });
    expect((await h.post('/api/call', { connector: 'nope', action: 'x', args: {} }, { auth: await guest(['read']) })).status).toBe(404);
    const alice = await h.post('/api/call', { connector: 'wxguest', action: 'forecast', args: { place: 'Bled' } }, { auth: await appAuth(['read']) });
    expect(alice.status).toBe(200);
  });
});

describe('guest listings', () => {
  test('GET /api/connections for a guest lists only kind none connectors; a signed-in user sees all', async () => {
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch([]) });
    const guestList = await (await h.get('/api/connections', { auth: await guest(['read']) })).json();
    expect(guestList.connections.map((c) => c.name)).toEqual(['wxguest']);
    expect(guestList.connections[0]).toMatchObject({ kind: 'none', status: 'available' });
    const aliceList = await (await h.get('/api/connections', { auth: await appAuth(['read']) })).json();
    expect(aliceList.connections.map((c) => c.name)).toEqual([NAME, 'fleet', 'wxguest']);
  });

  test('the widget list (POST /embed/api/connections) is filtered the same way for a guest', async () => {
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch([]) });
    const res = await h.send(
      new Request(`${URL_BASE}/embed/api/connections`, {
        method: 'POST',
        headers: { Origin: 'https://connectors.flisk.si', 'content-type': 'application/json' },
        body: JSON.stringify({ t: await token({ ...GUEST, scopes: ['read'] }) }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).connections.map((c) => c.name)).toEqual(['wxguest']);
  });

  test('MCP for a guest: list_connections is filtered, describe of an oauth connector is refused, call of a none read runs', async () => {
    const seen = [];
    const h = harness({ catalog: guestCatalog(), fetch: wxFetch(seen) });
    const auth = await guest(['read']);

    const listed = await parseMcp(await mcp(h, auth, 'list_connections', {}));
    expect(listed.connections.map((c) => c.name)).toEqual(['wxguest']);

    const refusedDescribe = await mcp(h, auth, 'describe', { connector: NAME });
    expect((await refusedDescribe.json()).result.isError).toBe(true);
    expect(await parseMcp(await mcp(h, auth, 'describe', { connector: NAME }))).toEqual({ error: 'sign in' });

    const described = await parseMcp(await mcp(h, auth, 'describe', { connector: 'wxguest' }));
    expect(described.actions.map((a) => a.id)).toEqual(['forecast', 'note_post']);

    const read = await parseMcp(await mcp(h, auth, 'call', { connector: 'wxguest', action: 'forecast', args: { place: 'Oslo' } }));
    expect(read).toEqual({ result: { untrusted: true, source: 'wxguest', data: { celsius: 12 } } });
    expect(seen).toEqual(['https://wx.example.test/forecast?place=Oslo']);

    expect(await parseMcp(await mcp(h, auth, 'call', { connector: 'wxguest', action: 'note_post', args: {} }))).toEqual({ error: 'sign in' });
  });
});
