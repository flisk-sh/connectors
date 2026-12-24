import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { importJWK, importPKCS8, jwtVerify, SignJWT } from 'jose';
import { callersWithKeys, newestKey, PRACTICE_TOKEN_TYPE, ServiceJwtError, serviceJwtOf, signServiceJwt, verifyServiceJwt } from '../src/service-jwt.js';
import { pair } from './signing-key.js';

const NOW = 1_800_000_000;
const FLEET = 'https://fleet.flisk.si';
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');

async function reason(promise) {
  const err = await promise.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(ServiceJwtError);
  return err.reason;
}

let ship, next, bot, callers;
beforeAll(async () => {
  [ship, next, bot] = await Promise.all([pair(), pair(), pair()]);
  callers = {
    ship: { keys: { k1: ship.pub, k2: next.pub }, actions: ['pod_run', 'pod_stop'], why: ['person', 'cleanup'] },
    bot: { keys: { b1: bot.pub }, actions: ['pod_run'], why: ['person'], logins: ['Flisk-Bot'] },
  };
});
const check = (token, over = {}) => verifyServiceJwt(token, { callers, aud: FLEET, action: 'pod_run', now: NOW, ...over });
const sign = (over, key = ship.priv, now = NOW) => signServiceJwt({ iss: 'ship', kid: 'k1', aud: FLEET, login: 'alice', action: 'pod_run', why: 'person', ...over }, key, now);
// Signs any claims, as a caller with a faulty or changed signer would.
async function signRaw(claims, header = {}) {
  const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(ship.priv, 'base64url').toString('base64')}\n-----END PRIVATE KEY-----`;
  const all = { iss: 'ship', act: { sub: 'ship' }, sub: 'alice', aud: FLEET, scope: 'pod_run', why: 'person', iat: NOW, exp: NOW + 60, jti: 'a'.repeat(22), ...claims };
  return new SignJWT(all).setProtectedHeader({ alg: 'EdDSA', typ: 'flisk-service+jwt', kid: 'k1', ...header }).sign(await importPKCS8(pem, 'EdDSA'));
}

describe('service tokens', () => {
  test('a caller may only do what its list says, for the reasons it lists', async () => {
    expect(await reason(check(await sign({ action: 'connect_provider' }), { action: 'connect_provider' }))).toBe('scope');
    expect(await reason(check(await sign({ why: 'approved' })))).toBe('why');
  });

  test('bot acts for its one login only, whatever the case', async () => {
    const as = (login) => sign({ iss: 'bot', kid: 'b1', login }, bot.priv);
    expect((await check(await as('flisk-bot'))).iss).toBe('bot');
    expect(await reason(check(await as('alice')))).toBe('login_not_allowed');
  });

  test('one caller cannot sign as another', async () => {
    expect(await reason(check(await sign({}, bot.priv)))).toBe('signature');
  });

  test('two keys work during a replacement, and a removed key stops working', async () => {
    const old = await sign();
    const fresh = await sign({ kid: 'k2' }, next.priv);
    await check(old);
    await check(fresh);
    const after = { ship: { ...callers.ship, keys: { k2: next.pub } } };
    await check(fresh, { callers: after });
    expect(await reason(check(old, { callers: after }))).toBe('unknown_key');
  });

  test('a service with a broken public key refuses', async () => {
    expect(await reason(check(await sign(), { callers: { ship: { ...callers.ship, keys: { k1: 'broken' } } } }))).toBe('signature');
  });

  test('the caller hears about its own mistake when signing', async () => {
    expect(await reason(sign({ login: '' }))).toBe('sub');
    expect(await reason(sign({ why: 'because' }))).toBe('why');
  });

  test('a signed token verifies and returns who, for whom, what and why', async () => {
    const got = await check(await sign());
    expect(got).toMatchObject({ iss: 'ship', login: 'alice', action: 'pod_run', why: 'person', exp: NOW + 60 });
    expect(got.jti).not.toBe((await check(await sign())).jti);
  });

  test('it is a plain JWT that names the person and the service acting for them', async () => {
    const [header, claims] = (await sign()).split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url')));
    expect(header).toEqual({ alg: 'EdDSA', typ: 'flisk-service+jwt', kid: 'k1' });
    expect(claims).toMatchObject({ iss: 'ship', act: { sub: 'ship' }, sub: 'alice', aud: FLEET, scope: 'pod_run', why: 'person', iat: NOW, exp: NOW + 60 });
  });

  test('it lasts 60 seconds, with no extra time at the end: a service forgets a used jti then', async () => {
    const token = await sign();
    await check(token, { now: NOW + 59 });
    expect(await reason(check(token, { now: NOW + 60 }))).toBe('expired');
    expect(await reason(check(token, { now: NOW + 66 }))).toBe('expired');
  });

  test('it carries the GitHub id when the caller knows it, and passes without one', async () => {
    const token = await sign({ githubId: 583231 });
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    expect(claims.sub_id).toEqual({ format: 'iss_sub', iss: 'https://github.com', sub: '583231' });
    expect((await check(token)).githubId).toBe(583231);
    expect((await check(await sign({ githubId: Number.MAX_SAFE_INTEGER }))).githubId).toBe(Number.MAX_SAFE_INTEGER);
    for (const githubId of [undefined, null]) {
      const plain = await sign({ githubId });
      expect(JSON.parse(Buffer.from(plain.split('.')[1], 'base64url'))).not.toHaveProperty('sub_id');
      expect(await check(plain)).not.toHaveProperty('githubId');
    }
  });

  test('a GitHub id that is not a positive safe integer is refused, signing and checking', async () => {
    for (const githubId of [0, -1, 1.5, '583231', NaN, Number.MAX_SAFE_INTEGER + 1]) expect(await reason(sign({ githubId }))).toBe('sub_id');
    const id = { format: 'iss_sub', iss: 'https://github.com' };
    for (const sub_id of [
      null, 'x', 583231, {},
      { ...id, sub: 583231 }, { ...id, sub: '0' }, { ...id, sub: '-1' }, { ...id, sub: '1.5' }, { ...id, sub: '007' }, { ...id, sub: '1e3' },
      { ...id, sub: '9007199254740992' },
      { ...id, iss: 'https://gitlab.com', sub: '1' },
      { format: 'opaque', id: '1' },
    ]) expect(await reason(check(await signRaw({ sub_id })))).toBe('sub_id');
  });

  test('a token is good for one service and one action', async () => {
    const token = await sign();
    expect(await reason(check(token, { aud: 'https://host.flisk.si' }))).toBe('aud');
    expect(await reason(check(token, { action: 'pod_stop' }))).toBe('scope');
    expect(await reason(check(await signRaw({ aud: [FLEET, 'https://host.flisk.si'] })))).toBe('aud');
  });

  test('a service that forgot its origin or action refuses everything', async () => {
    expect(await reason(check(await signRaw({ aud: undefined }), { aud: undefined }))).toBe('aud');
    expect(await reason(check(await signRaw({ scope: undefined }), { action: undefined }))).toBe('scope');
  });

  test('a changed token, one without a signature and another kind of JWT are refused', async () => {
    const [header, payload, sig] = (await sign()).split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    const forged = b64u(JSON.stringify({ ...claims, sub: 'mallory' }));
    expect(await reason(check(`${header}.${forged}.${sig}`))).toBe('signature');
    expect(await reason(check(`${header}.${payload}.`))).toBe('signature');
    const none = b64u(JSON.stringify({ alg: 'none', typ: 'flisk-service+jwt', kid: 'k1' }));
    expect(await reason(check(`${none}.${payload}.`))).toBe('format');
    // The public key used as an HMAC secret, the classic mix-up.
    const hs = `${b64u(JSON.stringify({ alg: 'HS256', typ: 'flisk-service+jwt', kid: 'k1' }))}.${payload}`;
    const key = await crypto.subtle.importKey('raw', Buffer.from(ship.pub, 'base64url'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    expect(await reason(check(`${hs}.${b64u(await crypto.subtle.sign('HMAC', key, Buffer.from(hs)))}`))).toBe('format');
    expect(await reason(check(await signRaw({}, { typ: 'JWT' })))).toBe('typ');
  });

  test('the service that signs and the service that acts are the same', async () => {
    expect(await reason(check(await signRaw({ act: { sub: 'bot' } })))).toBe('act');
  });

  test('names from Object.prototype are not callers or keys', async () => {
    expect(await reason(check(await signRaw({ iss: 'constructor' })))).toBe('unknown_caller');
    expect(await reason(check(await signRaw({}, { kid: 'toString' })))).toBe('unknown_key');
  });

  test('a badly made but signed token is refused', async () => {
    for (const [over, why] of [
      [{ exp: NOW + 3600 }, 'exp'],
      [{ exp: undefined }, 'exp'],
      [{ iat: undefined }, 'iat'],
      [{ iat: NOW + 30, exp: NOW + 90 }, 'iat'],
      [{ sub: 'anon-12345678' }, 'sub'],
      [{ sub: 'a/b' }, 'sub'],
      [{ jti: '' }, 'jti'],
      [{ act: undefined }, 'act'],
    ]) expect(await reason(check(await signRaw(over)))).toBe(why);
    await check(await signRaw({ iat: NOW + 5, exp: NOW + 65 })); // a clock slightly ahead
  });

  test('junk is refused as a ServiceJwtError', async () => {
    for (const junk of [undefined, null, '', 'a', 'a.b.c', 'fs1.e30.x', 'e30.e30.', 'e30.bnVsbA.x', 'x'.repeat(5000)]) await reason(check(junk));
  });

  test('the token is found by its type, in the header only, and never from a browser page', async () => {
    const token = await sign();
    const req = (headers) => new Request(`${FLEET}/v1/pods?token=${token}`, { headers });
    expect(serviceJwtOf(req({ authorization: `Bearer ${token}` }))).toBe(token);
    for (const other of ['Bearer fleet_abcdef', 'Bearer a.b.c', `Bearer ${await signRaw({}, { typ: 'JWT' })}`, 'Service fs1.a.b']) expect(serviceJwtOf(req({ authorization: other }))).toBeNull();
    expect(serviceJwtOf(req({}))).toBeNull();
    expect(() => serviceJwtOf(req({ authorization: `Bearer ${token}`, origin: 'https://ship.flisk.si' }))).toThrow('origin');
  });

  test('the caller signs with its newest key', () => {
    expect(newestKey({ FS1_KEY_202612210923: 'old', FS1_KEY_202702190923: 'new', FS1_KEY_202802190923: '', FS1_KEY_x: 'no', FS1_PUB_SHIP_202801010000: 'no' })).toEqual({ kid: '202702190923', privateKey: 'new' });
    expect(newestKey({ FLEET_SERVICE_SECRET: 'x' })).toBeNull();
  });

  test('the service finds each caller its own public keys by name', () => {
    const env = { FS1_PUB_SHIP_202612210923: 'a', FS1_PUB_SHIP_202702190923: 'b', FS1_PUB_BOT_202612210923: 'c', FS1_PUB_SHIP_TEST_202612210923: 'd', FS1_PUB_EVIL_202612210923: 'e' };
    const got = callersWithKeys({ ship: { actions: ['pod_run'], why: ['person'] }, bot: {}, 'ship-test': {}, learn: {} }, env);
    expect(got.ship).toEqual({ actions: ['pod_run'], why: ['person'], keys: { 202612210923: 'a', 202702190923: 'b' } });
    expect([got.bot.keys, got['ship-test'].keys, got.learn.keys]).toEqual([{ 202612210923: 'c' }, { 202612210923: 'd' }, {}]);
    expect(got.evil).toBeUndefined();
  });

  // TypeScript callers in other repos (flisk-inference) read the type above the function. Without it, a new optional field is required there.
  test('the type of signServiceJwt names every field, and the two optional ones as optional', () => {
    const source = readFileSync(new URL('../src/service-jwt.js', import.meta.url), 'utf8');
    const type = /@param \{\{ (.+) \}\} call/.exec(source)[1].split(', ').map((field) => field.split(':')[0]);
    const fields = /function signServiceJwt\(\{ (.+?) \}/.exec(source)[1].split(', ');
    expect(type.map((name) => name.replace('?', '')).sort()).toEqual(fields.sort());
    expect(type.filter((name) => name.endsWith('?'))).toEqual(['githubId?', 'mode?']);
  });

  test('the file imports only jose, so another repo can copy it', () => {
    const imports = readFileSync(new URL('../src/service-jwt.js', import.meta.url), 'utf8').match(/^\s*import\b.*$/gm);
    expect(imports).toHaveLength(1);
    expect(imports[0]).toEndWith("from 'jose';");
  });
});

// ADR 0151, lane B1: a practice session's token. Mode only narrows.
describe('practice tokens', () => {
  const PRACTICE = 'practice-0123456789ab';
  let practiceCallers;
  beforeAll(() => {
    practiceCallers = {
      ship: { keys: { k1: ship.pub }, actions: ['pod_run', 'pod_stop'], why: ['person', 'cleanup'], practice: ['pod_run'] },
      bot: { keys: { b1: bot.pub }, actions: ['pod_run'], why: ['person'], practice: ['pod_run'] },
      next: { keys: { k1: ship.pub }, actions: ['pod_run'], why: ['person'] },
    };
  });
  const practice = (over, key = ship.priv) => sign({ login: PRACTICE, mode: 'practice', ...over }, key);
  const ok = (token, over = {}) => check(token, { callers: practiceCallers, ...over });
  const refused = (token, over = {}) => reason(ok(token, over));
  const rawPractice = (claims, header = {}) => signRaw({ sub: PRACTICE, mode: 'practice', ...claims }, { typ: PRACTICE_TOKEN_TYPE, ...header });

  test('a practice token says so, in the claim and in the header type, and has no GitHub id', async () => {
    const token = await practice();
    const [header, claims] = token.split('.').slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url')));
    expect(header).toEqual({ alg: 'EdDSA', typ: 'flisk-service-practice+jwt', kid: 'k1' });
    expect(claims).toMatchObject({ sub: PRACTICE, mode: 'practice', scope: 'pod_run' });
    expect(claims).not.toHaveProperty('sub_id');
    expect(PRACTICE_TOKEN_TYPE).toBe(header.typ);
  });

  test('it passes when the caller list marks the action for practice, and the result names the practice owner', async () => {
    expect(await ok(await practice())).toMatchObject({ iss: 'ship', login: PRACTICE, action: 'pod_run', mode: 'practice', owner: `practice:${PRACTICE}` });
  });

  test('it is refused when the caller list has no practice mark for that action, or no practice list at all', async () => {
    expect(await refused(await practice({ action: 'pod_stop' }), { action: 'pod_stop' })).toBe('practice');
    expect(await refused(await practice({ iss: 'next' }), {})).toBe('practice');
    expect(await reason(check(await practice()))).toBe('practice'); // the caller lists of the other tests have no practice list
  });

  test('practice does not widen: an action outside the caller list stays refused, practice mark or not', async () => {
    const wide = { ship: { ...practiceCallers.ship, practice: ['pod_run', 'connect_provider'] } };
    expect(await reason(check(await practice({ action: 'connect_provider' }), { callers: wide, action: 'connect_provider' }))).toBe('scope');
    expect(await refused(await practice({ why: 'approved' }))).toBe('why');
    expect(await refused(await practice({ iss: 'bot', kid: 'b1' }, bot.priv), { callers: { bot: { ...practiceCallers.bot, logins: ['flisk-bot'] } } })).toBe('login_not_allowed');
  });

  test('an unknown mode value is refused, on any kind of token', async () => {
    for (const mode of ['Practice', 'practice ', 'prod', 'full', '', null, false, true, 1, ['practice'], { mode: 'practice' }]) {
      expect(await refused(await signRaw({ mode }))).toBe('mode');
      expect(await refused(await rawPractice({ mode }))).toBe('mode');
    }
    expect(await reason(sign({ mode: 'full' }))).toBe('mode');
    expect(await reason(sign({ mode: '' }))).toBe('mode');
  });

  test('the claim and the header type must agree', async () => {
    expect(await refused(await signRaw({ sub: PRACTICE, mode: 'practice' }))).toBe('mode'); // practice claim, ordinary type
    expect(await refused(await signRaw({}, { typ: PRACTICE_TOKEN_TYPE }))).toBe('mode'); // practice type, no claim
    expect(await refused(await signRaw({ sub: PRACTICE }, { typ: PRACTICE_TOKEN_TYPE }))).toBe('mode');
  });

  test('a practice token is for a practice id only, and never carries a GitHub id', async () => {
    for (const login of ['alice', 'practice-', 'practice-0123456789a', 'practice-0123456789abc', 'practice-0123456789AB', 'Practice-0123456789ab', 'practice-0123456789ag']) {
      expect(await reason(sign({ login, mode: 'practice' }))).toBe('mode');
      expect(await refused(await rawPractice({ sub: login }))).toBe('mode');
    }
    expect(await reason(sign({ login: PRACTICE, mode: 'practice', githubId: 583231 }))).toBe('mode');
    const sub_id = { format: 'iss_sub', iss: 'https://github.com', sub: '583231' };
    expect(await refused(await rawPractice({ sub_id }))).toBe('mode');
  });

  test('a token without mode behaves as before, also with a practice list and a practice-looking name', async () => {
    expect(await ok(await sign())).toEqual({ iss: 'ship', login: 'alice', action: 'pod_run', why: 'person', jti: expect.any(String), exp: NOW + 60 });
    const real = await ok(await sign({ login: PRACTICE }));
    expect(real).not.toHaveProperty('mode');
    expect(real).not.toHaveProperty('owner');
  });

  test('an old copy of the file refuses a practice token, so a service that has not synced cannot treat it as ordinary', async () => {
    // What the old verifyServiceJwt and serviceJwtOf did: one accepted header type, and the token found by that type only.
    const token = await practice();
    const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: ship.pub }, 'EdDSA');
    const oldCheck = jwtVerify(token, key, { algorithms: ['EdDSA'], typ: 'flisk-service+jwt', audience: FLEET, currentDate: new Date(NOW * 1000) });
    expect((await oldCheck.catch((e) => e)).claim).toBe('typ');
    const old = new Request(`${FLEET}/v1/pods`, { headers: { authorization: `Bearer ${token}` } });
    expect(serviceJwtOf(old)).toBe(token); // the new file finds it, to refuse it for the caller list
    expect(JSON.parse(Buffer.from(token.split('.')[0], 'base64url')).typ).not.toBe('flisk-service+jwt');
  });

  test('a token of another type is still not a service token', async () => {
    const other = await signRaw({}, { typ: 'flisk-service-practice' });
    expect(serviceJwtOf(new Request(`${FLEET}/v1/pods`, { headers: { authorization: `Bearer ${other}` } }))).toBeNull();
    expect(await reason(check(other))).toBe('typ');
  });

  test('a practice token still lasts 60 seconds, once checked for one service', async () => {
    const token = await practice();
    await ok(token, { now: NOW + 59 });
    expect(await refused(token, { now: NOW + 60 })).toBe('expired');
    expect(await refused(token, { aud: 'https://host.flisk.si' })).toBe('aud');
  });
});
