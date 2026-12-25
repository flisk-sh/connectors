// github-stand.js as an app would use it: only fetch and the app's secret.
import { expect, test } from 'bun:test';
import { signAppToken } from '../src/app-token.js';
import { githubStand } from './github-stand.js';

test('an app reads, asks for a change, and saves it after the yes, all in memory', async () => {
  const stand = await githubStand({ login: 'ann', repo: 'ann/shop', files: { 'a.txt': 'one\n', 'b.txt': 'two\n' } });
  const post = async (path, scopes, body) => {
    const auth = await signAppToken({ app: 'chat', login: 'ann', exp: Math.floor(Date.now() / 1000) + 60, scopes }, stand.appSecret);
    const res = await stand.fetch(`https://connectors.test${path}`, { method: 'POST', headers: { authorization: `App ${auth}`, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    return { status: res.status, body: await res.json() };
  };
  const call = (action, args) => post('/api/call', ['read', 'write'], { connector: 'github', action, args: { repo: 'ann/shop', ...args } });
  const { commit, files } = (await call('list_files', {})).body.result.data;
  expect(files.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
  expect((await call('read_file', { commit, path: 'b.txt' })).body.result.data.text).toBe('two\n');

  const asked = await call('save_change', { branch: 'flisk/three', base: commit, title: 'Three', files: [{ path: 'b.txt', content: 'three\n' }] });
  expect(asked.body.pending.preview.files[0].patch).toBe('@@ -1,1 +1,1 @@\n-two\n+three');
  expect(stand.pulls()).toEqual([]);
  expect((await post(`/api/pending/${asked.body.pending.id}/approve`, ['approve'])).status).toBe(200);
  expect(stand.pulls()).toMatchObject([{ head: 'flisk/three', base: 'main', title: 'Three' }]);
  expect([stand.files('flisk/three')['b.txt'], stand.files()['b.txt']]).toEqual(['three\n', 'two\n']);
});
