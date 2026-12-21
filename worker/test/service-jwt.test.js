import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { importPKCS8, SignJWT } from 'jose';
import { callersWithKeys, newestKey, ServiceJwtError, serviceJwtOf, signServiceJwt, verifyServiceJwt } from '../src/service-jwt.js';

const NOW = 1_800_000_000;
const FLEET = 'https://fleet.flisk.si';
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');

async function pair() {
  const p = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return { priv: b64u(await crypto.subtle.exportKey('pkcs8', p.privateKey)), pub: b64u(await crypto.subtle.exportKey('raw', p.publicKey)) };
}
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
    expect(await reason(check(await signRaw({ act: { sub: 'bot' } })))).toBe('act');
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

  test('a service with a broken public key refuses', async () => {
    expect(await reason(check(await sign(), { callers: { ship: { ...callers.ship, keys: { k1: 'broken' } } } }))).toBe('signature');
  });

  test('the caller hears about its own mistake when signing', async () => {
    expect(await reason(sign({ login: '' }))).toBe('sub');
    expect(await reason(sign({ why: 'because' }))).toBe('why');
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

  test('the file imports only jose, so another repo can copy it', () => {
    const imports = readFileSync(new URL('../src/service-jwt.js', import.meta.url), 'utf8').match(/^\s*import\b.*$/gm);
    expect(imports).toHaveLength(1);
    expect(imports[0]).toEndWith("from 'jose';");
  });
});
