import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { handle } from '../src/index.js';

const get = (path, accept, method = 'GET') => handle(new Request(`https://connectors.flisk.si${path}`, { method, headers: { accept } }), {});

test('a person at a wrong address gets a 404 page that leads back to the front page', async () => {
  const res = await get('/no-such-page', 'text/html,*/*;q=0.8');
  expect(res.status).toBe(404);
  expect(res.headers.get('content-type')).toContain('text/html');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.text()).toContain('<a href="/">');
  expect(await (await get('/no-such-page', 'text/html', 'HEAD')).text()).toBe('');
});

test('a program at a wrong address, and every wrong /api/ address, still get JSON', async () => {
  for (const [path, accept] of [['/no-such-page', 'application/json'], ['/api/no-such-thing', 'text/html']]) {
    const res = await get(path, accept);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  }
});

test('the front page has a share image of 1200x630', async () => {
  expect(await (await get('/', 'text/html')).text()).toContain('<meta property="og:image" content="https://connectors.flisk.si/og.png">');
  const png = readFileSync(new URL('../public/og.png', import.meta.url));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
});
