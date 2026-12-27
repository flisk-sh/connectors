// The owner makes a GitHub App from any device (ADR 0167).
import { beforeAll, describe, expect, test } from 'bun:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { ENV, NOW, URL_BASE, harness } from './support.js';
import { b64urlToBytes, bytesToB64url, encodeUtf8 } from '../src/base64url.js';
import { BUTTONS_SECONDS, CODES_SECONDS, JOB_SAVING_SECONDS, JOB_SILENT_SECONDS } from '../src/setup-app.js';

const OWNER = 42;
const ON = { ...ENV, SETUP_OWNERS: ` ${OWNER}, 77` };
const CODE = 'one-time_CODE123';
const CLAIMS = {
  repository: 'flisk-sh/secrets', repository_id: '1485191984', repository_owner_id: '278132201', ref: 'refs/heads/main', ref_type: 'branch',
  event_name: 'workflow_dispatch', workflow_ref: 'flisk-sh/secrets/.github/workflows/setup-app.yml@refs/heads/main', environment: 'rotation',
  runner_environment: 'github-hosted', run_id: '900', run_attempt: '1',
};
const SHIP = { app: 'ship-app', manifest: { name: 'Flisk "Ship"', description: 'Reads <b>your</b> repositories.', default_permissions: { contents: 'read', metadata: 'read' } } };
const CHAT = { app: 'projects-app', manifest: { name: 'Flisk Chat', description: 'Saves changes.', default_permissions: { contents: 'write', metadata: 'read' } } };

let github; let stranger; let jwks; let login; let loginPublic; let box; let boxPublic;
beforeAll(async () => {
  github = await generateKeyPair('RS256', { extractable: true });
  stranger = await generateKeyPair('RS256');
  jwks = { keys: [{ ...(await exportJWK(github.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] };
  login = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  loginPublic = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', login.publicKey)));
  box = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
  boxPublic = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('spki', box.publicKey)));
});

function setup({ keys = () => Response.json(jwks) } = {}) {
  let now = NOW;
  const h = harness({ now: () => now, fetch: async (url) => (String(url).endsWith('/key') ? new Response(loginPublic) : keys()) });
  const jobToken = (claims = {}, { key = github.privateKey, aud = `${URL_BASE}/setup/app`, iss = 'https://token.actions.githubusercontent.com', iat = now, exp = now + 300 } = {}) =>
    new SignJWT({ ...CLAIMS, ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(iss).setAudience(aud).setIssuedAt(iat).setNotBefore(iat).setExpirationTime(exp).sign(key);
  const job = async (method, path, body, token) => h.send(new Request(URL_BASE + path, {
    method, headers: { authorization: `Bearer ${token ?? (await jobToken())}` }, ...(body ? { body: JSON.stringify(body) } : {}),
  }), ON);
  const open = (apps = [SHIP, CHAT], token) => job('POST', '/setup/app', { public_key: boxPublic, apps }, token);
  const signIn = async (id = OWNER) => {
    const payload = bytesToB64url(encodeUtf8(JSON.stringify({ login: 'alice', id, aud: URL_BASE, exp: now + 60 })));
    const token = `${payload}.${bytesToB64url(new Uint8Array(await crypto.subtle.sign('Ed25519', login.privateKey, encodeUtf8(payload))))}`;
    return h.send(new Request(`${URL_BASE}/setup/return`, { method: 'POST', body: new URLSearchParams({ flisk_token: token }) }), ON);
  };
  const cookie = async () => (await signIn()).headers.get('set-cookie').split(';')[0];
  const page = async (c) => (await h.get('/setup/app', { headers: { cookie: c }, env: ON })).text();
  const states = () => h.db.raw.query('SELECT app, state FROM setup_apps ORDER BY rowid').all();
  const back = (state, code = CODE) => h.get(`/setup/done?code=${code}&state=${state}`, { env: ON });
  const press = (state) => h.send(new Request(`${URL_BASE}/setup/make?state=${state}`, { method: 'POST', }), ON);
  return { ...h, press, tick: (s) => (now += s), jobToken, job, open, signIn, cookie, page, states, back };
}
const opened = async (sealed) => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, box.privateKey, b64urlToBytes(sealed))));

test('without owners in the settings none of it exists', async () => {
  const h = setup();
  for (const env of [ENV, { ...ENV, SETUP_OWNERS: '' }, { ...ENV, SETUP_OWNERS: 'alice,0' }]) {
    expect((await h.get('/setup/app', { env })).status).toBe(404);
    expect((await h.post('/setup/app', {}, { auth: `Bearer ${await h.jobToken()}`, env })).status).toBe(404);
  }
});

test('the whole way: the job asks, the owner presses, only the job can read the code', async () => {
  const h = setup();
  expect(await (await h.open()).json()).toEqual({ page: `${URL_BASE}/setup/app`, expires: NOW + CODES_SECONDS + 60 });
  const cookie = await h.cookie();
  const page = await h.page(cookie);
  expect(page).toContain('Can only read: code, names and descriptions.');
  expect(page).toContain('Can read and change: code.');
  expect(page).not.toContain('<b>your</b>');

  const [ship, chat] = h.states();
  expect(ship.state).not.toBe(chat.state);
  expect(page).toContain(`action="/setup/make?state=${ship.state}"`);
  const pressed = await h.press(ship.state);
  expect(pressed.status).toBe(200);
  const going = await pressed.text();
  expect(going).toContain(`action="https://github.com/organizations/flisk-sh/settings/apps/new?state=${ship.state}"`);
  const manifest = JSON.parse(going.match(/name="manifest" value="([^"]+)"/)[1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)));
  expect(pressed.headers.get('referrer-policy')).toBe('origin');
  const nonce = going.match(/<script nonce="([\w-]{22})">/)[1];
  expect(pressed.headers.get('content-security-policy')).toContain(`script-src 'nonce-${nonce}';`);
  expect(manifest).toEqual({ ...SHIP.manifest, redirect_url: `${URL_BASE}/setup/done` });

  const res = await h.back(ship.state);
  expect(res.status).toBe(303);
  expect(res.headers.get('location')).toBe(`${URL_BASE}/setup/app`);
  expect(JSON.stringify(h.db.raw.query('SELECT * FROM setup_apps').all())).not.toContain(CODE);
  expect(await h.page(cookie)).toContain('Saving its key');

  const { apps } = await (await h.job('GET', '/setup/app/job')).json();
  expect(apps.map((a) => [a.app, a.status])).toEqual([['ship-app', 'received'], ['projects-app', 'open']]);
  expect(await opened(apps[0].code)).toEqual({ app: 'ship-app', code: CODE });

  expect((await h.job('POST', '/setup/app/job', { app: 'ship-app', status: 'saved' })).status).toBe(200);
  expect(h.db.raw.query("SELECT code FROM setup_apps WHERE app = 'ship-app'").get().code).toBeNull();
  expect(await h.page(cookie)).toContain('its key is saved');
  await h.back(chat.state);
  await h.job('POST', '/setup/app/job', { app: 'projects-app', status: 'saved' });
  expect(await h.page(cookie)).toContain('<h1>Done. The keys are saved</h1>');
});

describe('who is let in', () => {
  test('a job with any other fact about it, a stranger\'s key, an old token or another audience is a 404', async () => {
    const h = setup();
    const tokens = await Promise.all([
      ...Object.keys(CLAIMS).filter((k) => !k.startsWith('run_')).map((k) => h.jobToken({ [k]: 'other' })),
      ...Object.keys(CLAIMS).map((k) => h.jobToken({ [k]: undefined })),
      h.jobToken({}, { key: stranger.privateKey }),
      h.jobToken({}, { aud: URL_BASE }),
      h.jobToken({}, { iss: 'https://example.com' }),
      h.jobToken({}, { iat: NOW - 700, exp: NOW + 300 }),
      h.jobToken({}, { iat: NOW - 500, exp: NOW - 100 }),
      'nonsense',
    ]);
    for (const token of tokens) expect((await h.open([SHIP], token)).status).toBe(404);
    expect(h.states()).toEqual([]);
    expect((await h.open([SHIP])).status).toBe(200);
  });

  test('when GitHub\'s keys cannot be read, nobody is let in, and the job may ask again', async () => {
    for (const keys of [() => new Response('no', { status: 500 }), () => Promise.reject(new Error('down')), () => new Response('<html>')]) {
      expect((await setup({ keys }).open()).status).toBe(503);
    }
  });

  test('another run cannot read the codes or change the result, and a new run ends the old one', async () => {
    const h = setup();
    await h.open([SHIP]);
    await h.back(h.states()[0].state);
    for (const other of [{ run_id: '901' }, { run_attempt: '2' }]) {
      expect((await h.job('GET', '/setup/app/job', null, await h.jobToken(other))).status).toBe(404);
      expect((await h.job('POST', '/setup/app/job', { app: 'ship-app', status: 'saved' }, await h.jobToken(other))).status).toBe(404);
    }
    await h.open([CHAT], await h.jobToken({ run_id: '901' }));
    expect((await h.job('GET', '/setup/app/job')).status).toBe(404);
    expect(h.states().map((s) => s.app)).toEqual(['projects-app']);
  });

  test('a person who is not signed in goes to login, and one who is not the owner sees nothing', async () => {
    const h = setup();
    await h.open();
    const res = await h.get('/setup/app', { env: ON });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`https://login.flisk.si/start?return=${encodeURIComponent(`${URL_BASE}/setup/return`)}&post=1`);
    const other = await h.signIn(43);
    expect(other.status).toBe(403);
    expect(other.headers.get('set-cookie')).toBeNull();
    expect(await other.text()).not.toContain('Flisk Chat');
    expect((await h.get('/setup/app', { headers: { cookie: '__Host-setup_owner=v1.a.b' }, env: ON })).status).toBe(302);
  });

  test('the sign-in ends after an hour, and at once for somebody taken off the list', async () => {
    const h = setup();
    await h.open();
    const cookie = await h.cookie();
    expect((await h.get('/setup/app', { headers: { cookie }, env: { ...ON, SETUP_OWNERS: '77' } })).status).toBe(302);
    h.tick(3601);
    expect((await h.get('/setup/app', { headers: { cookie }, env: ON })).status).toBe(302);
  });
});

describe('no press loses a key', () => {
  test('without a job that waits there is no button', async () => {
    const h = setup();
    const cookie = await h.cookie();
    expect(await h.page(cookie)).toContain('No GitHub App is waiting');
    await h.open();
    expect(await h.page(cookie)).toContain('<button>');
    h.tick(JOB_SILENT_SECONDS + 1);
    expect(await h.page(cookie)).toContain('The job has stopped');
    expect(await h.page(cookie)).not.toContain('<button>');
    await h.job('GET', '/setup/app/job');
    expect(await h.page(cookie)).toContain('<button>');
  });

  test('the buttons go fifteen minutes before the last code is taken', async () => {
    const h = setup();
    await h.open([SHIP]);
    const [{ state }] = h.states();
    h.tick(BUTTONS_SECONDS);
    await h.job('GET', '/setup/app/job');
    expect(await h.page(await h.cookie())).not.toContain('<button>');
    await h.back(state);
    expect((await (await h.job('GET', '/setup/app/job')).json()).apps[0].status).toBe('received');
    expect(await h.page(await h.cookie())).toContain('Saving its key');
  });

  test('a button on an old page does not reach GitHub', async () => {
    const h = setup();
    await h.open([SHIP]);
    const [{ state }] = h.states();
    const refused = async () => {
      const res = await h.press(state);
      expect([res.status, res.headers.get('location')]).toEqual([303, `${URL_BASE}/setup/app`]);
    };
    h.tick(JOB_SILENT_SECONDS);
    await refused();
    await h.job('GET', '/setup/app/job');
    expect((await h.press(state)).status).toBe(200);
    await h.back(state);
    await refused();
    await h.open([SHIP], await h.jobToken({ run_id: '901' }));
    await refused();
  });

  test('a job that asks twice, because our answer was lost, keeps the same buttons', async () => {
    const h = setup();
    await h.open();
    const before = h.states();
    h.tick(30);
    expect((await (await h.open()).json()).expires).toBe(NOW + CODES_SECONDS + 60);
    expect(h.states()).toEqual(before);
  });

  test('a slow save does not take the other button away', async () => {
    const h = setup();
    await h.open();
    await h.back(h.states()[0].state);
    h.tick(JOB_SILENT_SECONDS + 10);
    await h.job('POST', '/setup/app/job', { app: 'ship-app', status: 'saved' });
    expect(await h.page(await h.cookie())).toContain('<button>');
  });

  test('a database that fails for a moment does not lose the code, and the error is not thrown on', async () => {
    const h = setup();
    await h.open([SHIP]);
    const [{ state }] = h.states();
    const real = h.db.prepare;
    h.db.prepare = () => { throw new Error('D1 down'); };
    const res = await h.back(state);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain(CODE);
    h.db.prepare = real;
    expect((await h.back(state)).status).toBe(303);
    expect((await (await h.job('GET', '/setup/app/job')).json()).apps[0].status).toBe('received');
  });

  test('a code after the end is not kept', async () => {
    const h = setup();
    await h.open([SHIP]);
    h.tick(CODES_SECONDS);
    const late = await h.back(h.states()[0].state);
    expect(late.status).toBe(410);
    expect(await late.text()).toContain('Delete that App on GitHub');
    expect((await (await h.job('GET', '/setup/app/job')).json()).apps[0]).toEqual({ app: 'ship-app', status: 'open', code: null });
  });

  test('a code with an unknown state, a strange code and a second code change nothing', async () => {
    const h = setup();
    await h.open([SHIP]);
    const [{ state }] = h.states();
    expect((await h.back('x'.repeat(43))).status).toBe(410);
    await h.back(state, 'a%20b');
    const read = async () => (await (await h.job('GET', '/setup/app/job')).json()).apps[0];
    expect((await read()).status).toBe('open');
    await h.back(state);
    const first = await read();
    await h.back(state, 'second');
    expect(await read()).toEqual(first);
  });

  test('a job that stopped after the press, or could not save, says to delete the App', async () => {
    const h = setup();
    await h.open([SHIP]);
    await h.back(h.states()[0].state);
    const cookie = await h.cookie();
    await h.job('POST', '/setup/app/job', { app: 'ship-app', status: 'failed' });
    expect(await h.page(cookie)).toContain('A key was not saved');
    await h.open([SHIP], await h.jobToken({ run_id: '901' }));
    await h.back(h.states()[0].state);
    h.tick(JOB_SILENT_SECONDS + 1);
    expect(await h.page(cookie)).toContain('Saving its key');
    h.tick(JOB_SAVING_SECONDS);
    expect(await h.page(cookie)).toContain('Only if it did not save the key');
  });
});

test('a wrong body from the job is refused', async () => {
  const h = setup();
  const wide = { app: 'x', manifest: { ...SHIP.manifest, default_permissions: { contents: 'admin' } } };
  for (const body of [{ public_key: boxPublic, apps: [] }, { public_key: boxPublic, apps: [SHIP, SHIP] }, { public_key: boxPublic, apps: [wide] }, { public_key: 'AAAA', apps: [SHIP] }, { apps: [SHIP] }]) {
    expect((await h.job('POST', '/setup/app', body)).status).toBe(400);
  }
  await h.open([SHIP]);
  expect((await h.job('POST', '/setup/app/job', { app: 'ship-app', status: 'open' })).status).toBe(400);
});

test('the page runs no script, cannot be framed, and has no secret address to leak', async () => {
  const h = setup();
  await h.open();
  const res = await h.get('/setup/app', { headers: { cookie: await h.cookie() }, env: ON });
  const csp = res.headers.get('content-security-policy');
  for (const part of ["default-src 'none'", "form-action 'self' https://github.com;", "frame-ancestors 'none'"]) expect(csp).toContain(part);
  expect(csp).not.toContain('script-src');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('cache-control')).toBe('no-store');
});
