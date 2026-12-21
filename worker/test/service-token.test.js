import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { answerCheck, ServiceTokenError, serviceTokenOf, signingKey, signServiceToken, verifyServiceToken, withPublicKeys } from '../src/service-token.js';

const NOW = 1_800_000_000;
const FLEET = 'https://fleet.flisk.si';
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const call = (over = {}) => ({ iss: 'ship', kid: 'k1', aud: FLEET, login: 'alice', action: 'pod_run', why: 'person', ...over });

async function pair() {
  const p = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return {
    priv: b64u(await crypto.subtle.exportKey('pkcs8', p.privateKey)),
    pub: b64u(await crypto.subtle.exportKey('raw', p.publicKey)),
  };
}
async function reason(promise) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ServiceTokenError);
    return err.reason;
  }
  throw new Error('expected a refusal');
}

let ship, next, bot, callers;
beforeAll(async () => {
  [ship, next, bot] = await Promise.all([pair(), pair(), pair()]);
  callers = {
    ship: { keys: { k1: ship.pub, k2: next.pub }, actions: ['pod_run', 'pod_stop'], why: ['person', 'cleanup'] },
    bot: { keys: { b1: bot.pub }, actions: ['pod_run'], why: ['person'], logins: ['Flisk-Bot'] },
  };
});
const check = (token, over = {}) => verifyServiceToken(token, { callers, aud: FLEET, action: 'pod_run', now: NOW, ...over });
const sign = (over, key = ship.priv, now = NOW) => signServiceToken(call(over), key, now);
// Signs any payload, as a caller with a faulty or changed signer would.
async function signRaw(over) {
  const payload = { ...call(), iat: NOW, exp: NOW + 60, jti: 'a'.repeat(22), ...over };
  const head = `fs1.${b64u(Buffer.from(JSON.stringify(payload)))}`;
  const key = await crypto.subtle.importKey('pkcs8', Buffer.from(ship.priv, 'base64url'), 'Ed25519', false, ['sign']);
  return `${head}.${b64u(await crypto.subtle.sign('Ed25519', key, Buffer.from(head)))}`;
}

describe('fs1 service tokens', () => {
  test('a signed token verifies and returns who, for whom, what and why', async () => {
    const got = await check(await sign());
    expect(got).toMatchObject({ iss: 'ship', login: 'alice', action: 'pod_run', why: 'person', exp: NOW + 60 });
    expect(got.jti).not.toBe((await check(await sign())).jti);
  });

  test('it lasts 60 seconds', async () => {
    const token = await sign();
    await check(token, { now: NOW + 59 });
    expect(await reason(check(token, { now: NOW + 60 }))).toBe('expired');
  });

  test('a token is good for one service and one action', async () => {
    const token = await sign();
    expect(await reason(check(token, { aud: 'https://host.flisk.si' }))).toBe('aud');
    expect(await reason(check(token, { action: 'pod_stop' }))).toBe('action');
  });

  test('a service that forgot its origin or action refuses everything', async () => {
    const token = await signRaw({ aud: undefined, action: undefined });
    expect(await reason(check(token, { aud: undefined }))).toBe('aud');
    expect(await reason(check(await sign(), { action: undefined }))).toBe('action');
  });

  test('a caller may only do what its list says, for the reasons it lists', async () => {
    expect(await reason(check(await sign({ action: 'connect_provider' }), { action: 'connect_provider' }))).toBe('action');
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

  test('a changed payload is refused', async () => {
    const [prefix, payload, sig] = (await sign()).split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    const forged = b64u(Buffer.from(JSON.stringify({ ...claims, login: 'mallory' })));
    expect(await reason(check(`${prefix}.${forged}.${sig}`))).toBe('signature');
    expect(await reason(check(`${prefix}.${payload}.`))).toBe('signature');
  });

  test('names from Object.prototype are not callers or keys', async () => {
    expect(await reason(check(await signRaw({ iss: 'constructor' })))).toBe('unknown_caller');
    expect(await reason(check(await signRaw({ kid: 'toString' })))).toBe('unknown_key');
    expect(await reason(check(await signRaw({ iss: ['ship'] })))).toBe('unknown_caller');
  });

  test('a badly made but signed token is refused', async () => {
    for (const [over, why] of [
      [{ exp: NOW + 3600 }, 'time'],
      [{ exp: 'soon' }, 'time'],
      [{ iat: NOW + 30, exp: NOW + 90 }, 'not_yet'],
      [{ login: 'anon-12345678' }, 'login'],
      [{ login: 'a/b' }, 'login'],
      [{ jti: '' }, 'jti'],
    ]) expect(await reason(check(await signRaw(over)))).toBe(why);
    await check(await signRaw({ iat: NOW + 5, exp: NOW + 65 })); // a clock slightly ahead
  });

  test('junk is refused as a ServiceTokenError', async () => {
    for (const junk of [undefined, null, '', 'fs1', 'fs1..', 'fa1.e30.x', 'fs1.bnVsbA.x', 'fs1.%.x', 'x'.repeat(5000)]) await reason(check(junk));
  });

  test('a service with a broken public key refuses', async () => {
    expect(await reason(check(await sign(), { callers: { ship: { ...callers.ship, keys: { k1: 'broken' } } } }))).toBe('signature');
  });

  test('the caller hears about its own mistake when signing', async () => {
    expect(await reason(sign({ login: '' }))).toBe('login');
    expect(await reason(sign({ why: 'because' }))).toBe('why');
  });

  test('the token is read from the header only, and never from a browser page', () => {
    const req = (headers) => new Request(`${FLEET}/v1/pods?token=fs1.a.b`, { headers });
    expect(serviceTokenOf(req({ authorization: 'Service fs1.a.b' }))).toBe('fs1.a.b');
    expect(serviceTokenOf(req({ authorization: 'Bearer fs1.a.b' }))).toBeNull();
    expect(serviceTokenOf(req({}))).toBeNull();
    expect(() => serviceTokenOf(req({ authorization: 'Service fs1.a.b', origin: 'https://ship.flisk.si' }))).toThrow('origin');
  });

  test('the caller signs with its newest key', () => {
    expect(signingKey({ FS1_KEY_202612210923: 'old', FS1_KEY_202702190923: 'new', FS1_KEY_x: 'no', FS1_PUB_SHIP_202801010000: 'no' })).toEqual({ kid: '202702190923', privateKey: 'new' });
    expect(signingKey({ FLEET_SERVICE_SECRET: 'x' })).toBeNull();
  });

  test('the service finds each caller its own public keys by name', () => {
    const env = { FS1_PUB_SHIP_202612210923: 'a', FS1_PUB_SHIP_202702190923: 'b', FS1_PUB_BOT_202612210923: 'c', FS1_PUB_SHIP_TEST_202612210923: 'd', FS1_PUB_EVIL_202612210923: 'e' };
    const got = withPublicKeys({ ship: { actions: ['pod_run'], why: ['person'] }, bot: {}, 'ship-test': {}, learn: {} }, env);
    expect(got.ship).toEqual({ actions: ['pod_run'], why: ['person'], keys: { 202612210923: 'a', 202702190923: 'b' } });
    expect([got.bot.keys, got['ship-test'].keys, got.learn.keys]).toEqual([{ 202612210923: 'c' }, { 202612210923: 'd' }, {}]);
    expect(got.evil).toBeUndefined();
  });

  test('the test address says whether a key works, and a test token does nothing else', async () => {
    const get = async (token) => (await answerCheck(new Request(`${FLEET}/fs1/check`, { headers: token ? { authorization: `Service ${token}` } : {} }), { callers, aud: FLEET, now: NOW })).status;
    const token = await sign({ action: 'check', why: 'cleanup' });
    expect(await get(token)).toBe(204);
    expect(await get(await sign({ iss: 'bot', kid: 'b1', action: 'check', why: 'cleanup' }, bot.priv))).toBe(204);
    expect(await get(await sign({ action: 'check', why: 'cleanup' }, bot.priv))).toBe(401);
    expect(await get(await sign())).toBe(401);
    expect(await get(null)).toBe(401);
    expect(await reason(check(token))).toBe('action');
  });

  test('the file imports nothing, so another repo can copy it', () => {
    expect(readFileSync(new URL('../src/service-token.js', import.meta.url), 'utf8')).not.toMatch(/^\s*import\b/m);
  });
});
