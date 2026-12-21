// What both service token formats must do. service-token.test.js (fs1) and service-jwt.test.js run these cases until fs1 is gone.
import { expect, test } from 'bun:test';

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
export async function pair() {
  const p = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return { priv: b64u(await crypto.subtle.exportKey('pkcs8', p.privateKey)), pub: b64u(await crypto.subtle.exportKey('raw', p.publicKey)) };
}

// keys() gives {ship, next, bot, callers} once they are made; words are the format's own reasons for a bad action and login.
export function sharedCases({ keys, sign, check, reason, words }) {
  test('a caller may only do what its list says, for the reasons it lists', async () => {
    expect(await reason(check(await sign({ action: 'connect_provider' }), { action: 'connect_provider' }))).toBe(words.action);
    expect(await reason(check(await sign({ why: 'approved' })))).toBe('why');
  });

  test('bot acts for its one login only, whatever the case', async () => {
    const as = (login) => sign({ iss: 'bot', kid: 'b1', login }, keys().bot.priv);
    expect((await check(await as('flisk-bot'))).iss).toBe('bot');
    expect(await reason(check(await as('alice')))).toBe('login_not_allowed');
  });

  test('one caller cannot sign as another', async () => {
    expect(await reason(check(await sign({}, keys().bot.priv)))).toBe('signature');
  });

  test('two keys work during a replacement, and a removed key stops working', async () => {
    const { next, callers } = keys();
    const old = await sign();
    const fresh = await sign({ kid: 'k2' }, next.priv);
    await check(old);
    await check(fresh);
    const after = { ship: { ...callers.ship, keys: { k2: next.pub } } };
    await check(fresh, { callers: after });
    expect(await reason(check(old, { callers: after }))).toBe('unknown_key');
  });

  test('a service with a broken public key refuses', async () => {
    const { callers } = keys();
    expect(await reason(check(await sign(), { callers: { ship: { ...callers.ship, keys: { k1: 'broken' } } } }))).toBe('signature');
  });

  test('the caller hears about its own mistake when signing', async () => {
    expect(await reason(sign({ login: '' }))).toBe(words.login);
    expect(await reason(sign({ why: 'because' }))).toBe('why');
  });
}
