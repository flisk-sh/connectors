import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { DELETE, DELETES_PER_HOUR, personData, READ, secretIn } from '../src/person-data.js';
import { signServiceJwt } from '../src/service-jwt.js';
import { pair } from './signing-key.js';

const NOW = 1_800_000_000_000;
const SHIP = 'https://ship.flisk.si';
const KID = '202612220900';
let account, other;
beforeAll(async () => { [account, other] = await Promise.all([pair(), pair()]); });

const token = (action, over = {}, key = account.priv, now = NOW / 1000) => signServiceJwt({ iss: 'account', kid: KID, aud: SHIP, login: 'ana', githubId: 7, action, why: 'person', ...over }, key, now);
function service(over = {}) {
  const seen = new Set();
  const calls = [];
  const opts = {
    env: { [`FS1_PUB_ACCOUNT_${KID}`]: account.pub, [`FS1_PUB_PLATFORM_${KID}`]: other.pub }, service: 'ship', origin: SHIP, now: NOW,
    read: async (p) => { calls.push(['read', p]); return { projects: [{ repo: 'ana/shop' }], keys: [{ provider: 'x', has_key: true, key_added_at: '2026-12-01' }] }; },
    remove: async (p) => { calls.push(['remove', p]); return { status: 'completed', stays: [{ what: 'your public name', why: 'so nobody else takes it', until: '2027-01-21' }] }; },
    firstUse: async ({ jti }) => !seen.has(jti) && !!seen.add(jti),
    countDelete: async () => 1,
    ...over,
  };
  const ask = async (method, jwt, path = '/person-data', headers = {}) => {
    const res = await personData(new Request(SHIP + path, { method, headers: { ...(jwt && { authorization: `Bearer ${jwt}` }), ...headers } }), opts);
    return res && { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
  };
  return { calls, ask };
}
const quiet = async (level, run) => {
  const spy = spyOn(console, level).mockImplementation(() => {});
  try { return [await run(), spy.mock.calls.map((c) => c[0])]; } finally { spy.mockRestore(); }
};

describe('person data', () => {
  test('a download: the service, the time and the data, for the id in the token, never cached', async () => {
    const s = service();
    const got = await s.ask('GET', await token(READ));
    expect(got).toMatchObject({ status: 200, cache: 'no-store', body: { service: 'ship', at: '2027-01-15T08:00:00.000Z', data: { projects: [{ repo: 'ana/shop' }] } } });
    expect(s.calls).toEqual([['read', { login: 'ana', githubId: 7 }]]);
  });
  test('a deletion says what stays, why and until when, and its token works once', async () => {
    const s = service();
    const jwt = await token(DELETE);
    const [first] = await quiet('log', () => s.ask('DELETE', jwt));
    expect(first.body).toMatchObject({ status: 'completed', stays: [{ until: '2027-01-21' }] });
    expect((await s.ask('DELETE', jwt)).status).toBe(401);
    expect(s.calls).toHaveLength(1);
  });
  test('refused before anything is read or deleted', async () => {
    const s = service();
    const refused = async (method, jwt, headers) => (await quiet('warn', () => s.ask(method, jwt, '/person-data', headers)))[0].status;
    expect(await refused('GET', null)).toBe(401);
    expect(await refused('DELETE', await token(READ))).toBe(401);
    expect(await refused('GET', await token(DELETE))).toBe(401);
    expect(await refused('DELETE', await token(DELETE, { iss: 'platform' }, other.priv))).toBe(401);
    expect(await refused('DELETE', await token(DELETE, {}, other.priv))).toBe(401);
    expect(await refused('DELETE', await token(DELETE, { why: 'cleanup' }))).toBe(401);
    expect(await refused('DELETE', await token(DELETE, { aud: 'https://fleet.flisk.si' }))).toBe(401);
    expect(await refused('DELETE', await token(DELETE, {}, account.priv, NOW / 1000 - 61))).toBe(401);
    expect(await refused('DELETE', await token(DELETE, { githubId: undefined }))).toBe(403);
    expect(await refused('DELETE', await token(DELETE), { origin: 'https://evil.example' })).toBe(401);
    expect(await refused('POST', await token(DELETE))).toBe(405);
    expect(s.calls).toEqual([]);
  });
  test('other paths are not touched', async () => {
    expect(await service().ask('GET', null, '/api/projects')).toBeNull();
  });
  test('too many deletions in an hour are refused, and the log says it', async () => {
    const s = service({ countDelete: async () => DELETES_PER_HOUR + 1 });
    const [got, lines] = await quiet('error', async () => s.ask('DELETE', await token(DELETE)));
    expect(got.status).toBe(429);
    expect(lines[0]).toContain('too many deletes');
    expect(s.calls).toEqual([]);
  });
  test('a failure or an unclear answer is never "completed", and does not leak its reason', async () => {
    for (const remove of [async () => { throw new Error('pod 1234 is\nstuck'); }, async () => undefined, async () => ({ status: 'done', stays: [] }), async () => ({ status: 'completed' })]) {
      const [got, lines] = await quiet('error', async () => service({ remove }).ask('DELETE', await token(DELETE)));
      expect(got.status).toBe(502);
      expect(JSON.stringify(got.body)).not.toContain('1234');
      expect(lines[0]).not.toContain('\\n');
    }
  });
  test('a download with a secret in it is not sent', async () => {
    const [got, lines] = await quiet('error', async () => service({ read: async () => ({ keys: [{ key_enc: 'abc' }] }) }).ask('GET', await token(READ)));
    expect(got.status).toBe(500);
    expect(lines[0]).toContain('keys[0].key_enc');
    expect(lines[0]).not.toContain('abc');
  });
  test('what counts as a secret', () => {
    for (const bad of [{ token: 'x' }, { refreshToken: 'x' }, { a: { client_secret: 'x' } }, { apiKey: 'x' }, { password: 'x' }, { credentials: { a: 1 } }]) expect(secretIn(bad)).not.toBeNull();
    for (const fine of [{ has_token: true }, { token: null }, { key_added_at: '2026-12-01' }, { tokens: 12 }, { name: 'token' }, { secrets: [] }]) expect(secretIn(fine)).toBeNull();
  });
});
