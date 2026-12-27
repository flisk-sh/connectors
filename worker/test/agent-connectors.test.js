// ADR 0165: one connector more or less for an agent that is already connected.
import { describe, expect, test } from 'bun:test';
import { ENV, NAME, NOW, SECRETS, harness, token } from './support.js';
import { OWN_COMPUTER, sha256b64 } from '../src/agents.js';
import { createCatalog } from '../src/catalog.js';
import analytics from '../../connectors/analytics.json';
import maps from '../../connectors/maps.json';
import weather from '../../connectors/weather.json';

const ON = { ...ENV, AGENTS_ENABLED: '1', FS1_KEY_202612250000: 'AA' };
const PATH = '/api/agents/connectors';
const auth = async (scopes = ['manage'], login = 'alice') => `App ${await token({ app: 'account', scopes, login }, SECRETS.account)}`;

async function world(connectors = ['weather'], id = 'conn-1', login = 'alice') {
  const h = harness({ catalog: createCatalog({ weather, maps, analytics }) });
  const t = 'fat_' + id.padEnd(43, 'x');
  await h.db.prepare('INSERT INTO agent_connections (id, login, github_id, client_name, connectors, created) VALUES (?, ?, 1, ?, ?, ?)').bind(id, login, 'Claude', JSON.stringify(connectors), NOW).run();
  await h.db.prepare("INSERT INTO agent_tokens (hash, kind, conn_id, expires) VALUES (?, 'access', ?, ?)").bind(await sha256b64(t), id, NOW + 3600).run();
  const send = (method, path, authorization, body) => h.send(new Request('https://connectors.flisk.si' + path, { method, headers: { authorization, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }), ON);
  const change = async (body, a) => { const res = await send('POST', PATH, a ?? (await auth()), body); return [res.status, await res.json()]; };
  const ask = async (query, a) => { const res = await send('GET', `${PATH}?${query}`, a ?? (await auth(['read']))); return [res.status, await res.json()]; };
  const kept = async () => JSON.parse((await h.db.prepare('SELECT connectors FROM agent_connections WHERE id = ?').bind(id).first()).connectors);
  const describe = async (connector) => {
    const res = await send('POST', '/mcp', `Bearer ${t}`, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'describe', arguments: { connector } } });
    return JSON.parse((await res.json()).result.content[0].text);
  };
  return { h, t, send, change, ask, kept, describe };
}

describe('adding a connector', () => {
  test('counts at once, with the token the agent has already', async () => {
    const { change, describe } = await world();
    expect((await describe('maps')).error).toBe('not_ticked');
    expect(await change({ id: 'conn-1', add: 'maps' })).toEqual([200, { connectors: ['weather', 'maps'] }]);
    expect((await describe('maps')).name).toBe('maps');
    // Pressing twice changes nothing.
    expect(await change({ id: 'conn-1', add: 'maps' })).toEqual([200, { connectors: ['weather', 'maps'] }]);
  });

  test('other people\'s data is added only when it was ticked, and only where there is such a box', async () => {
    const { change } = await world();
    expect((await change({ id: 'conn-1', add: 'analytics' }))[1].connectors).toEqual(['weather', 'analytics']);
    expect((await change({ id: 'conn-1', add: 'analytics', others: 'yes' }))[1].connectors).toEqual(['weather', 'analytics']);
    expect((await change({ id: 'conn-1', add: 'analytics', others: true }))[1].connectors).toEqual(['weather', 'analytics', 'analytics:others']);
    expect((await change({ id: 'conn-1', add: 'maps', others: true }))[1].connectors).not.toContain('maps:others');
  });

  test('not for another person\'s agent, an ended one, or something nobody can tick', async () => {
    const { h, change, ask, kept } = await world();
    const mallory = [await auth(['manage'], 'mallory'), await auth(['read'], 'mallory')];
    expect(await change({ id: 'conn-1', add: 'maps' }, mallory[0])).toEqual([404, { error: 'not_found' }]);
    expect(await ask('agent=conn-1&connector=maps', mallory[1])).toEqual([404, { error: 'not_found' }]);
    for (const add of ['flisk-ai', 'nothing', 'analytics:others', NAME, '']) {
      expect((await change({ id: 'conn-1', add }))[0]).toBe(404);
      expect((await ask(`agent=conn-1&connector=${add}`))[0]).toBe(404);
    }
    await h.db.prepare("UPDATE agent_connections SET revoked_at = 1 WHERE id = 'conn-1'").run();
    expect((await change({ id: 'conn-1', add: 'maps' }))[0]).toBe(404);
    expect((await ask('agent=conn-1&connector=maps'))[0]).toBe(404);
    expect(await kept()).toEqual(['weather']);
  });

  test('neither the agent itself nor another app can do it', async () => {
    const { t, change, ask, kept } = await world();
    const chat = `App ${await token({ app: 'chat', scopes: ['read', 'manage'] })}`;
    for (const a of [`Bearer ${t}`, chat, await auth(['approve'])]) {
      expect([401, 403]).toContain((await change({ id: 'conn-1', add: 'maps' }, a))[0]);
      expect([401, 403]).toContain((await ask('agent=conn-1&connector=maps', a))[0]);
    }
    expect((await change({ id: 'conn-1', add: 'maps' }, await auth(['read'])))[0]).toBe(403);
    expect(await kept()).toEqual(['weather']);
  });

  test('an unclear request changes nothing', async () => {
    const { change, kept } = await world();
    for (const body of [undefined, [], { id: 'conn-1' }, { id: 7, add: 'maps' }, { id: 'conn-1', add: 'maps', remove: 'weather' }, { add: 'maps' }]) expect((await change(body))[0]).toBe(400);
    expect(await kept()).toEqual(['weather']);
  });
});

test('the page gets what it has to show, before anything changes', async () => {
  const { ask, kept } = await world();
  expect(await ask('agent=conn-1&connector=analytics')).toEqual([200, {
    agent: { id: 'conn-1', name: 'Claude', connectors: ['weather'], created: NOW, local: false },
    connector: { name: 'analytics', title: analytics.title, about: analytics.about ?? null, others_data: analytics.othersData, others: analytics.capabilities.filter((c) => c.othersData).map((c) => c.title) },
  }]);
  expect(await kept()).toEqual(['weather']);
});
test('the page can tell an app on the person\'s own computer', async () => {
  const { h, ask } = await world();
  await h.db.prepare('UPDATE agent_connections SET client_name = ?').bind(OWN_COMPUTER).run();
  expect((await ask('agent=conn-1&connector=maps'))[1].agent.local).toBe(true);
});

describe('taking a connector away', () => {
  test('counts at once and takes its second box with it', async () => {
    const { change, describe } = await world(['weather', 'analytics', 'analytics:others']);
    expect(await change({ id: 'conn-1', remove: 'analytics' })).toEqual([200, { connectors: ['weather'] }]);
    expect((await describe('analytics')).error).toBe('not_ticked');
  });
  test('the second box alone can go', async () => {
    expect((await (await world(['analytics', 'analytics:others'])).change({ id: 'conn-1', remove: 'analytics:others' }))[1].connectors).toEqual(['analytics']);
  });
  test('the last one stays, and so does Flisk AI: both are Disconnect', async () => {
    expect(await (await world(['analytics', 'analytics:others'])).change({ id: 'conn-1', remove: 'analytics' })).toEqual([409, { error: 'last_connector' }]);
    expect(await (await world(['weather', 'flisk-ai'])).change({ id: 'conn-1', remove: 'flisk-ai' })).toEqual([409, { error: 'disconnect_instead' }]);
  });
  test('one that Flisk no longer offers can go too', async () => {
    expect((await (await world(['weather', 'gone'])).change({ id: 'conn-1', remove: 'gone' }))[1].connectors).toEqual(['weather']);
  });
});
