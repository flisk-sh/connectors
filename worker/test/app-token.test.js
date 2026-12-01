import { describe, expect, test } from 'bun:test';
import { AppTokenError, signAppToken, verifyAppToken, MAX_TTL_SECONDS } from '../src/app-token.js';

const NOW = 1_800_000_000;
const SECRETS = { chat: 'chat-secret-value', account: 'account-secret-value' };
const claims = (over = {}) => ({ app: 'chat', login: 'alice', exp: NOW + 60, scopes: ['read'], ...over });

async function reason(promise) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AppTokenError);
    return err.reason;
  }
  throw new Error('expected a refusal');
}

describe('fa1 app tokens', () => {
  test('a signed token verifies and returns its claims', async () => {
    const token = await signAppToken(claims({ scopes: ['read', 'write'] }), SECRETS.chat);
    expect(token.startsWith('fa1.')).toBe(true);
    expect(token.split('.')).toHaveLength(3);
    const got = await verifyAppToken(token, { secrets: SECRETS, now: NOW });
    expect(got).toEqual({ app: 'chat', login: 'alice', exp: NOW + 60, scopes: ['read', 'write'] });
  });

  test('an expired token is refused', async () => {
    const token = await signAppToken(claims({ exp: NOW }), SECRETS.chat);
    expect(await reason(verifyAppToken(token, { secrets: SECRETS, now: NOW }))).toBe('expired');
  });

  test('an exp more than 300 seconds ahead is refused; exactly 300 is accepted', async () => {
    const far = await signAppToken(claims({ exp: NOW + MAX_TTL_SECONDS + 1 }), SECRETS.chat);
    expect(await reason(verifyAppToken(far, { secrets: SECRETS, now: NOW }))).toBe('exp_too_far');
    const edge = await signAppToken(claims({ exp: NOW + MAX_TTL_SECONDS }), SECRETS.chat);
    await expect(verifyAppToken(edge, { secrets: SECRETS, now: NOW })).resolves.toBeDefined();
  });

  test('a token signed with another app secret is refused (wrong app)', async () => {
    const token = await signAppToken(claims({ app: 'chat' }), SECRETS.account);
    expect(await reason(verifyAppToken(token, { secrets: SECRETS, now: NOW }))).toBe('signature');
  });

  test('a tampered payload fails the signature check', async () => {
    const token = await signAppToken(claims(), SECRETS.chat);
    const [v, , sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify(claims({ login: 'mallory' }))).toString('base64url');
    expect(await reason(verifyAppToken(`${v}.${forged}.${sig}`, { secrets: SECRETS, now: NOW }))).toBe('signature');
  });

  test('a token signed with a wrong secret is refused', async () => {
    const token = await signAppToken(claims(), 'not-the-secret');
    expect(await reason(verifyAppToken(token, { secrets: SECRETS, now: NOW }))).toBe('signature');
  });

  test('an app that is not in APP_SECRETS is refused', async () => {
    const token = await signAppToken(claims({ app: 'build' }), 'build-secret');
    expect(await reason(verifyAppToken(token, { secrets: SECRETS, now: NOW }))).toBe('unknown_app');
  });

  test('anonymous and malformed logins are refused', async () => {
    for (const login of ['anon-12345', 'ANON-x', 'bad_name', 'a'.repeat(40), '', 'x y']) {
      const token = await signAppToken(claims({ login }), SECRETS.chat);
      expect(await reason(verifyAppToken(token, { secrets: SECRETS, now: NOW }))).toBe('login');
    }
  });

  test('a guest login anon-<8 to 64 lowercase hex> is accepted and marked anon', async () => {
    for (const login of ['anon-0123abcd', `anon-${'f'.repeat(64)}`]) {
      const token = await signAppToken(claims({ login }), SECRETS.chat);
      const got = await verifyAppToken(token, { secrets: SECRETS, now: NOW });
      expect(got).toEqual({ app: 'chat', login, exp: NOW + 60, scopes: ['read'], anon: true });
    }
  });

  test('a login that only looks like a guest is refused (wrong length, case or characters)', async () => {
    for (const login of ['anon-0123abc', `anon-${'a'.repeat(65)}`, 'anon-0123ABCD', 'anon-0123xyzw', 'anon-', 'anon-0123abcd-x']) {
      const token = await signAppToken(claims({ login }), SECRETS.chat);
      expect(await reason(verifyAppToken(token, { secrets: SECRETS, now: NOW }))).toBe('login');
    }
  });

  test('an ordinary login has no anon claim', async () => {
    const got = await verifyAppToken(await signAppToken(claims(), SECRETS.chat), { secrets: SECRETS, now: NOW });
    expect('anon' in got).toBe(false);
  });

  test('a token that is not fa1 or has the wrong shape is refused', async () => {
    expect(await reason(verifyAppToken('fa2.a.b', { secrets: SECRETS, now: NOW }))).toBe('format');
    expect(await reason(verifyAppToken('fa1.onlytwo', { secrets: SECRETS, now: NOW }))).toBe('format');
    expect(await reason(verifyAppToken(undefined, { secrets: SECRETS, now: NOW }))).toBe('format');
  });
});
