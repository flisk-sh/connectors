// The google-drive adapter with a stubbed fetch: every action, the q escaping, upstream errors and the catalog shape.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { call, escapeQ } from '../../src/adapters/google-drive.js';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const env = { GDRIVE_ENABLED: 'true' };
const token = 'user-access-token';

// A fetch stub that answers with the given status and body, and records every call.
function stub(status, body) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

const twoFiles = {
  files: [
    { id: 'f1', name: 'Plan.docx', mimeType: 'application/vnd.google-apps.document', webViewLink: 'https://docs.google.com/document/d/f1/edit', modifiedTime: '2026-11-30T10:00:00Z' },
    { id: 'f2', name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet' },
  ],
};

describe('search_files', () => {
  test('happy path: the query is escaped, the token is sent, files are mapped', async () => {
    const s = stub(200, twoFiles);
    const out = await call({ action: 'search_files', args: { query: "O'Brien \\ notes" }, env, fetch: s.fetch, token });
    expect(out.files).toEqual([
      { id: 'f1', name: 'Plan.docx', mimeType: 'application/vnd.google-apps.document', url: 'https://docs.google.com/document/d/f1/edit', modifiedTime: '2026-11-30T10:00:00Z' },
      { id: 'f2', name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet', url: null, modifiedTime: null },
    ]);
    const { url, init } = s.calls[0];
    expect(url.startsWith(`${FILES}?`)).toBe(true);
    const params = new URL(url).searchParams;
    expect(params.get('q')).toBe("fullText contains 'O\\'Brien \\\\ notes' and trashed = false");
    expect(params.get('pageSize')).toBe('10');
    // The catalog promises newest first, so Drive must be asked to sort by modified time, newest first.
    expect(params.get('orderBy')).toBe('modifiedTime desc');
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('manual');
    expect(init.headers.authorization).toBe(`Bearer ${token}`);
  });

  test('the answer is capped at 10 files even when Google returns more (pageSize is ignored upstream)', async () => {
    const many = { files: Array.from({ length: 25 }, (_, i) => ({ id: `f${i}`, name: `File ${i}` })) };
    const out = await call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(200, many).fetch, token });
    expect(out.files.length).toBe(10);
    expect(out.files.map((f) => f.id)).toEqual(Array.from({ length: 10 }, (_, i) => `f${i}`));
  });

  test('an upstream body over 1 MB is a 502 and is not read or parsed in full', async () => {
    const huge = { files: [{ id: 'f1', name: 'a'.repeat(2 * 1024 * 1024) }] };
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(200, huge).fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('no files answers an empty list', async () => {
    const out = await call({ action: 'search_files', args: { query: 'nothing' }, env, fetch: stub(200, {}).fetch, token });
    expect(out).toEqual({ files: [] });
  });

  test('an empty or over-long query is refused 400 before any call', async () => {
    const s = stub(200, twoFiles);
    await expect(call({ action: 'search_files', args: { query: '   ' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'search_files', args: { query: 'x'.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('length counts characters (code points), not UTF-16 units: 200 emoji are accepted, 201 are refused', async () => {
    const rocket = '\u{1F680}';
    const s = stub(200, twoFiles);
    // 101 rockets are 101 characters but 202 UTF-16 units: must be accepted.
    await expect(call({ action: 'search_files', args: { query: rocket.repeat(101) }, env, fetch: s.fetch, token })).resolves.toMatchObject({ files: expect.any(Array) });
    expect(s.calls.length).toBe(1);
    // 201 rockets are over the 200-character limit.
    await expect(call({ action: 'search_files', args: { query: rocket.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(1);
  });

  test('upstream 500 is a 502, not a silent empty list', async () => {
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(500, 'boom').fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('a network failure is a 502', async () => {
    const fetch = async () => {
      throw new Error('socket closed');
    };
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('upstream 401 is a 401, so the gateway refreshes the token and retries once', async () => {
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(401, {}).fetch, token })).rejects.toMatchObject({ status: 401 });
  });

  test('403 insufficientPermissions (a missing scope) is a 401, which leads to a reconnect', async () => {
    const body = { error: { code: 403, errors: [{ reason: 'insufficientPermissions', message: 'Insufficient Permission' }] } };
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(403, body).fetch, token })).rejects.toMatchObject({ status: 401 });
  });

  test('any other 403 is a plain 502', async () => {
    const body = { error: { code: 403, errors: [{ reason: 'domainPolicy' }] } };
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(403, body).fetch, token })).rejects.toMatchObject({ status: 502 });
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(403, 'not json').fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('429 is a 429 that keeps Google Retry-After, with no retry loop', async () => {
    const s = stub(429, {});
    s.fetch = async (url, init) => {
      s.calls.push({ url: String(url), init });
      return new Response('', { status: 429, headers: { 'retry-after': '12' } });
    };
    const err = await call({ action: 'search_files', args: { query: 'a' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryAfter: '12' });
    expect(err.message).toContain('rate limit');
    expect(s.calls.length).toBe(1);
  });

  test('429 without Retry-After is a 429 with an empty retryAfter', async () => {
    const err = await call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(429, {}).fetch, token }).catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryAfter: '' });
  });

  test('through the gateway a Drive 429 reaches the caller as a 429 with retry-after, not a 502', async () => {
    const { createCatalog } = await import('../../src/catalog.js');
    const { ENV, appAuth, harness } = await import('../support.js');
    const { saveGrant } = await import('../../src/vault.js');
    const GDRIVE = JSON.parse(readFileSync(new URL('../../../connectors/google-drive.json', import.meta.url), 'utf8'));
    const h = harness({
      catalog: createCatalog({ 'google-drive': GDRIVE }),
      fetch: async (url) => {
        if (String(url).startsWith(FILES)) return new Response('', { status: 429, headers: { 'retry-after': '12' } });
        throw new Error(`unexpected ${url}`);
      },
    });
    await saveGrant(h.db, ENV, 'alice', 'google-drive', { access: 'access-1', refresh: 'refresh-1', expires: 1_800_000_000 + 3600 }, 1_800_000_000);
    const res = await h.post('/api/call', { connector: 'google-drive', action: 'search_files', args: { query: 'a' } }, { auth: await appAuth(['read']), env: { ...ENV, GDRIVE_ENABLED: 'true' } });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('12');
  });

  test('a 200 that is not JSON is a 502', async () => {
    await expect(call({ action: 'search_files', args: { query: 'a' }, env, fetch: stub(200, 'nope').fetch, token })).rejects.toMatchObject({ status: 502 });
  });
});

describe('open_file', () => {
  test('happy path: exact name, returns the web link only', async () => {
    const s = stub(200, { files: [{ webViewLink: 'https://docs.google.com/document/d/f1/edit', id: 'f1', name: 'Plan.docx' }] });
    const out = await call({ action: 'open_file', args: { name: "Plan's" }, env, fetch: s.fetch, token });
    expect(out).toEqual({ url: 'https://docs.google.com/document/d/f1/edit' });
    const params = new URL(s.calls[0].url).searchParams;
    expect(params.get('q')).toBe("name = 'Plan\\'s' and trashed = false");
    expect(params.get('fields')).toBe('files(webViewLink)');
  });

  test('no match answers a null link, not an error', async () => {
    expect(await call({ action: 'open_file', args: { name: 'Missing' }, env, fetch: stub(200, { files: [] }).fetch, token })).toEqual({ url: null });
  });

  test('upstream error is a 502', async () => {
    await expect(call({ action: 'open_file', args: { name: 'x' }, env, fetch: stub(503, '').fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('a missing name is refused 400 before any call', async () => {
    const s = stub(200, {});
    await expect(call({ action: 'open_file', args: {}, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('edge spaces are part of the exact name: the q carries the name untrimmed', async () => {
    const s = stub(200, { files: [] });
    await call({ action: 'open_file', args: { name: '  Report  ' }, env, fetch: s.fetch, token });
    const params = new URL(s.calls[0].url).searchParams;
    expect(params.get('q')).toBe("name = '  Report  ' and trashed = false");
  });

  test('a trailing-space name "Report " is not sent as "Report" (no other file is matched)', async () => {
    const s = stub(200, { files: [] });
    await call({ action: 'open_file', args: { name: 'Report ' }, env, fetch: s.fetch, token });
    expect(new URL(s.calls[0].url).searchParams.get('q')).toBe("name = 'Report ' and trashed = false");
  });

  test('an all-space name is refused 400 before any call', async () => {
    const s = stub(200, {});
    await expect(call({ action: 'open_file', args: { name: '   ' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('the 200-character limit counts the trimmed name, and the q keeps the spaces', async () => {
    const s = stub(200, { files: [] });
    const padded = ` ${'a'.repeat(200)} `;
    await call({ action: 'open_file', args: { name: padded }, env, fetch: s.fetch, token });
    expect(new URL(s.calls[0].url).searchParams.get('q')).toBe(`name = '${padded}' and trashed = false`);
    await expect(call({ action: 'open_file', args: { name: 'a'.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
  });
});

describe('open_drive', () => {
  test('returns the fixed My Drive URL and never calls Google or reads a token', async () => {
    const s = stub(200, {});
    const out = await call({ action: 'open_drive', args: {}, env, fetch: s.fetch, token: undefined });
    expect(out).toEqual({ url: 'https://drive.google.com/drive/my-drive' });
    expect(s.calls.length).toBe(0);
  });
});

describe('gate and actions', () => {
  test('nothing runs while GDRIVE_ENABLED is not true', async () => {
    const s = stub(200, twoFiles);
    for (const action of ['search_files', 'open_file', 'open_drive']) {
      await expect(call({ action, args: { query: 'a', name: 'a' }, env: {}, fetch: s.fetch, token })).rejects.toMatchObject({ status: 503 });
      await expect(call({ action, args: { query: 'a', name: 'a' }, env: { GDRIVE_ENABLED: 'yes' }, fetch: s.fetch, token })).rejects.toMatchObject({ status: 503 });
    }
    expect(s.calls.length).toBe(0);
  });

  test('an unknown action is refused 400', async () => {
    await expect(call({ action: 'delete_file', args: {}, env, fetch: stub(200, {}).fetch, token })).rejects.toMatchObject({ status: 400 });
  });
});

describe('escapeQ', () => {
  test('escapes backslash before the single quote', () => {
    expect(escapeQ("a'b")).toBe("a\\'b");
    expect(escapeQ('a\\b')).toBe('a\\\\b');
    expect(escapeQ("\\'")).toBe("\\\\\\'");
  });
});

describe('catalog shape (connectors/google-drive.json)', () => {
  const catalog = JSON.parse(readFileSync(new URL('../../../connectors/google-drive.json', import.meta.url), 'utf8'));

  test('every action has access, an http path or mcpTool, and returnsSecret false', () => {
    expect(catalog.service).toBe('google-drive');
    expect(catalog.kind).toBe('oauth');
    expect(catalog.capabilities.map((c) => c.id)).toEqual(['search_files', 'open_file', 'open_drive']);
    for (const c of catalog.capabilities) {
      expect(c.access).toBe('read');
      expect(typeof c.http === 'string' || typeof c.mcpTool === 'string').toBe(true);
      expect(c.returnsSecret).not.toBe(true);
    }
  });

  test('no write or spend action is in scope', () => {
    expect(catalog.capabilities.every((c) => c.access === 'read')).toBe(true);
  });
});
