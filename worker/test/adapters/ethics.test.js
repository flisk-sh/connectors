// The ethics adapter and the public list (ADR 0174). No network. The rules of the check itself are tested in client/ethics.test.js.
import { describe, expect, test } from 'bun:test';
import { call } from '../../src/adapters/ethics.js';
import rules from '../../../ethics/rules.json';
import { appAuth, harness } from '../support.js';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';

const check = (places) => call({ action: 'check', args: { places } });

describe('check', () => {
  test('answers for each place, in the order asked', async () => {
    expect(await check(['https://nobody-knows.example/', 'https://en.wikipedia.org/wiki/Bled', 'github:flisk-sh/ship', 'archive:nasa'])).toEqual({
      answers: [
        { place: 'https://nobody-knows.example/', answer: 'unknown' },
        { place: 'https://en.wikipedia.org/wiki/Bled', answer: 'trusted' },
        { place: 'github:flisk-sh/ship', answer: 'trusted' },
        { place: 'archive:nasa', answer: 'trusted' },
      ],
    });
  });
  test('one place may be plain text', async () => expect((await check('https://flisk.si/')).answers).toEqual([{ place: 'https://flisk.si/', answer: 'trusted' }]));
  test.each([[undefined], [[]], [{}], [['']], [[7]], [Array(51).fill('https://flisk.si/')], [['x'.repeat(2049)]]])('refuses bad input %#', async (places) => {
    await expect(check(places)).rejects.toMatchObject({ status: 400 });
  });
  test('an unknown action is refused', async () => { await expect(call({ action: 'block', args: {} })).rejects.toMatchObject({ status: 400 }); });
});

test('the gateway runs check for an app', async () => {
  const h = harness({ catalog: createCatalog(CATALOG) });
  const res = await h.post('/api/call', { connector: 'ethics', action: 'check', args: { places: ['https://flisk.si/'] } }, { auth: await appAuth(['read']) });
  expect(res.status).toBe(200);
  expect((await res.json()).result.data).toEqual({ answers: [{ place: 'https://flisk.si/', answer: 'trusted' }] });
});

test('everybody can read the list, and nobody can write it', async () => {
  const { default: worker } = await import('../../src/index.js');
  const at = (method) => worker.fetch(new Request('https://connectors.flisk.si/ethics/rules.json', { method, headers: { Origin: 'https://games.flisk.si' } }), {}, {});
  const res = await at('GET');
  expect(res.status).toBe(200);
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(await res.json()).toEqual(rules);
  expect((await at('POST')).status).toBe(405);
});
