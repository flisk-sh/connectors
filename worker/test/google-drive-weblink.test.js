// A hostile webViewLink from Drive must never reach the caller as a non-https or credentialed URL.
import { describe, expect, test } from 'bun:test';
import { call } from '../src/adapters/google-drive.js';

const env = { GDRIVE_ENABLED: 'true' };
const token = 'user-access-token';

function stub(body) {
  const fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  return fetch;
}

const hostile = [
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'https://user:pw@docs.google.com/x',
  'http://docs.google.com/x',
  'not a url',
];

describe('google-drive webViewLink is only kept when it is https without credentials', () => {
  for (const link of hostile) {
    test(`search_files drops ${link.slice(0, 30)}`, async () => {
      const out = await call({
        action: 'search_files',
        args: { query: 'a' },
        env,
        fetch: stub({ files: [{ id: 'f1', name: 'Doc', webViewLink: link }] }),
        token,
      });
      expect(out.files[0].url).toBeNull();
    });

    test(`open_file drops ${link.slice(0, 30)}`, async () => {
      const out = await call({
        action: 'open_file',
        args: { name: 'Doc' },
        env,
        fetch: stub({ files: [{ webViewLink: link }] }),
        token,
      });
      expect(out.url).toBeNull();
    });
  }

  test('a normal https link is returned unchanged', async () => {
    const link = 'https://docs.google.com/document/d/f1/edit';
    const out = await call({ action: 'open_file', args: { name: 'Doc' }, env, fetch: stub({ files: [{ webViewLink: link }] }), token });
    expect(out.url).toBe(link);
  });
});
