// Every call from connectors to fleet is signed for one person, one action and the right reason (ADR 0129).
import { beforeAll, describe, expect, test } from 'bun:test';
import DESC from '../../connectors/fleet-computers.json';
import { call, ROUTES } from '../src/adapters/fleet-computers.js';
import { platformConfigured } from '../src/catalog.js';
import { cleanFleetPods } from '../src/fleet-cleanup.js';
import { platformEnvOf } from '../src/gateway.js';
import { verifyServiceJwt } from '../src/service-jwt.js';
import { createFakeD1 } from './fake-d1.js';
import { pair } from './service-token-cases.js';

const KID = '202612210923';
const FLEET = 'https://fleet.flisk.si';
let key;
let env;
beforeAll(async () => {
  key = await pair();
  env = { [`FS1_KEY_${KID}`]: key.priv, FLEET_SERVICE_SECRET: 'shared' };
});
// What fleet lets connectors do (src/service-callers.js in flisk-sh/fleet).
const RULES = { actions: Object.keys(ROUTES).filter((a) => a !== 'providers'), why: ['approved', 'cleanup'] };
const claims = ({ headers }, action) =>
  verifyServiceJwt(headers.authorization.replace('Bearer ', ''), { callers: { connectors: { ...RULES, keys: { [KID]: key.pub } } }, aud: FLEET, action, now: Date.now() / 1000 });
const recorder = () => {
  const sent = [];
  return { sent, fetch: async (url, init) => (sent.push({ url, ...init }), Response.json({ id: 'p1' })) };
};
const ARGS = { pod_run: { id: 'p', command: 'ls' }, pod_write_file: { id: 'p', path: 'f', content: 'x' }, pod_read_file: { id: 'p', path: 'f' }, pod_share: { id: 'p', port: 3000 }, pod_stop: { id: 'p' } };

describe('calls to fleet', () => {
  test('each action is signed for itself and the user, and carries no shared secret', async () => {
    const { sent, fetch } = recorder();
    for (const action of RULES.actions) {
      await call({ action, args: ARGS[action], env, fetch, login: 'octo' });
      const req = sent.at(-1);
      expect(req.method).toBe(ROUTES[action][0]);
      expect(await claims(req, action)).toMatchObject({ iss: 'connectors', login: 'octo', why: 'approved' });
      expect(req.headers['x-on-behalf-of']).toBeUndefined();
      expect(JSON.stringify(req)).not.toContain('shared');
    }
    expect(new Set(sent.map((r) => r.headers.authorization)).size).toBe(RULES.actions.length);
  });

  test('the public price list gets no token', async () => {
    const { sent, fetch } = recorder();
    await call({ action: 'providers', env, fetch, login: 'octo' });
    expect(sent[0].headers.authorization).toBeUndefined();
  });

  test('a computer that could not be written down is stopped as a cleanup', async () => {
    const { sent, fetch } = recorder();
    const db = { prepare: () => ({ bind: () => ({ run: async () => { throw new Error('down'); } }) }) };
    await expect(call({ action: 'pod_create', env, fetch, login: 'octo', db })).rejects.toThrow('could not record');
    expect((await claims(sent[1], 'pod_stop')).why).toBe('cleanup');
  });

  test('the hourly stop is a cleanup for the owner, and needs only the signing key', async () => {
    const DB = createFakeD1();
    DB.raw.query("INSERT INTO fleet_pods (id, login, url, created, until) VALUES ('p1', 'ada', NULL, '2026-01-01', '2026-01-01')").run();
    const { sent, fetch } = recorder();
    expect(await cleanFleetPods({ DB, [`FS1_KEY_${KID}`]: key.priv }, fetch)).toEqual({ due: 1, stopped: 1 });
    expect(await claims(sent[0], 'pod_stop')).toMatchObject({ login: 'ada', why: 'cleanup' });
  });
});

describe('the settings the fleet connector sees', () => {
  test('it gets every signing key, and no other connector does', () => {
    expect(platformEnvOf(DESC, { ...env, FS1_PUB_SHIP_202612210923: 'x', OTHER: 'y' })).toEqual(env);
    expect(platformEnvOf({ platformEnv: ['MAPS_URL'] }, env)).toEqual({});
  });

  test('either key makes it available, and neither does not', () => {
    const rest = { FLEET_URL: FLEET, APP_HOST: 'app.flisk.si' };
    const desc = { ...DESC, kind: 'platform' };
    expect([{ [`FS1_KEY_${KID}`]: key.priv }, { FLEET_SERVICE_SECRET: 's' }, {}].map((k) => platformConfigured(desc, { ...rest, ...k }))).toEqual([true, true, false]);
  });
});
