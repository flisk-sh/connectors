// The Notion adapter with a stubbed fetch: search and create-page (happy path, upstream errors, refusals), the enable gate and the header rules.
import { describe, expect, test } from 'bun:test';
import { approvalSummary, call, plainTitle, toResult } from '../../src/adapters/notion.js';

const API = 'https://api.notion.com/v1';
const env = { NOTION_ENABLED: 'true' };
const token = 'user-access-token';
const PAGE_ID = '1d2c3b4a-0000-4000-8000-0123456789ab';

// A fetch stub that answers by path, and records every call. routes: {'/search': (body) => out, ...}
// out is a body, or {status, body}. An unknown path fails the test.
function stub(routes) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = String(url).replace(API, '');
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), init, path, body });
    const route = routes[path];
    if (!route) throw new Error(`unexpected path ${path}`);
    const out = route(body);
    const status = out && typeof out === 'object' && 'status' in out ? out.status : 200;
    const json = out && typeof out === 'object' && 'status' in out ? out.body : out;
    return new Response(typeof json === 'string' ? json : JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

const pageHit = {
  object: 'page',
  id: 'p1',
  url: 'https://www.notion.so/Roadmap-p1',
  last_edited_time: '2026-11-30T10:00:00.000Z',
  properties: { Name: { type: 'title', title: [{ plain_text: 'Road' }, { plain_text: 'map' }] } },
};
const dbHit = { object: 'database', id: 'd1', url: 'https://www.notion.so/Tasks-d1', title: [{ plain_text: 'Tasks' }], last_edited_time: null };

describe('search', () => {
  test('happy path: the query and page size go up, results come back mapped', async () => {
    const s = stub({ '/search': () => ({ results: [pageHit, dbHit] }) });
    const out = await call({ action: 'search', args: { query: 'roadmap' }, env, fetch: s.fetch, token });
    expect(out).toEqual({
      results: [
        { id: 'p1', type: 'page', title: 'Roadmap', url: 'https://www.notion.so/Roadmap-p1', lastEditedTime: '2026-11-30T10:00:00.000Z' },
        { id: 'd1', type: 'database', title: 'Tasks', url: 'https://www.notion.so/Tasks-d1', lastEditedTime: null },
      ],
    });
    const { init, body } = s.calls[0];
    expect(body).toEqual({ query: 'roadmap', page_size: 10, sort: { direction: 'descending', timestamp: 'last_edited_time' } });
    expect(init.headers.authorization).toBe(`Bearer ${token}`);
    expect(init.headers['notion-version']).toBe('2022-06-28');
    expect(init.redirect).toBe('manual');
  });

  test('a query of 1 to 200 characters is required', async () => {
    const s = stub({});
    await expect(call({ action: 'search', args: { query: '  ' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'search', args: { query: 'x'.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('an upstream 429 is a 502 the gateway shows', async () => {
    const s = stub({ '/search': () => ({ status: 429, body: { code: 'rate_limited' } }) });
    await expect(call({ action: 'search', args: { query: 'x' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('an upstream 401 is passed up so the gateway asks for a reconnect', async () => {
    const s = stub({ '/search': () => ({ status: 401, body: { code: 'unauthorized' } }) });
    await expect(call({ action: 'search', args: { query: 'x' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 401 });
  });

  test('a non-JSON upstream answer is a 502', async () => {
    const s = stub({ '/search': () => 'not json' });
    await expect(call({ action: 'search', args: { query: 'x' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 502 });
  });
});

describe('create-page', () => {
  test('happy path under the named parent: the title property and the parent id are sent', async () => {
    const s = stub({ '/pages': () => ({ id: 'new1', url: 'https://www.notion.so/New-new1' }) });
    const out = await call({ action: 'create-page', args: { title: 'Build checklist', parentPageId: PAGE_ID }, env, fetch: s.fetch, token });
    expect(out).toEqual({ id: 'new1', url: 'https://www.notion.so/New-new1', title: 'Build checklist' });
    expect(s.calls.length).toBe(1);
    expect(s.calls[0].body).toEqual({
      parent: { page_id: PAGE_ID },
      properties: { title: { title: [{ text: { content: 'Build checklist' } }] } },
    });
  });

  test('a null parentPageId is treated as absent: the first shared page is the parent', async () => {
    const s = stub({
      '/search': () => ({ results: [{ id: PAGE_ID, object: 'page' }] }),
      '/pages': () => ({ id: 'new3', url: null }),
    });
    const out = await call({ action: 'create-page', args: { title: 'Notes', parentPageId: null }, env, fetch: s.fetch, token });
    expect(out.id).toBe('new3');
    expect(s.calls[1].body.parent).toEqual({ page_id: PAGE_ID });
  });

  test('without a parent, the first page shared with the integration is the parent', async () => {
    const s = stub({
      '/search': () => ({ results: [{ id: PAGE_ID, object: 'page' }] }),
      '/pages': () => ({ id: 'new2', url: null }),
    });
    const out = await call({ action: 'create-page', args: { title: 'Notes' }, env, fetch: s.fetch, token });
    expect(out.id).toBe('new2');
    expect(s.calls[0].body).toEqual({ query: '', page_size: 1, filter: { property: 'object', value: 'page' } });
    expect(s.calls[1].body.parent).toEqual({ page_id: PAGE_ID });
  });

  test('no shared page at all is a 400 the person can act on', async () => {
    const s = stub({ '/search': () => ({ results: [] }) });
    await expect(call({ action: 'create-page', args: { title: 'Notes' }, env, fetch: s.fetch, token })).rejects.toMatchObject({
      status: 400,
      message: 'No page is shared with the Flisk integration yet',
    });
    expect(s.calls.length).toBe(1);
  });

  test('a page that is not shared with the integration maps to a plain 400 message', async () => {
    const s = stub({ '/pages': () => ({ status: 404, body: { code: 'object_not_found', message: 'Could not find page' } }) });
    await expect(call({ action: 'create-page', args: { title: 'Notes', parentPageId: PAGE_ID }, env, fetch: s.fetch, token })).rejects.toMatchObject({
      status: 400,
      message: 'That page is not shared with the Flisk integration yet',
    });
  });

  test('an upstream 429 on create is a 502', async () => {
    const s = stub({ '/pages': () => ({ status: 429, body: { code: 'rate_limited' } }) });
    await expect(call({ action: 'create-page', args: { title: 'Notes', parentPageId: PAGE_ID }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 502 });
  });

  test('a parent that is not a Notion id is refused before any call', async () => {
    const s = stub({});
    await expect(call({ action: 'create-page', args: { title: 'Notes', parentPageId: 'not an id' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('a title of 1 to 200 characters is required', async () => {
    const s = stub({});
    await expect(call({ action: 'create-page', args: { title: '' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'create-page', args: { title: 'x'.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });
});

describe('length counts characters (code points), not UTF-16 units', () => {
  // '🚀' is one character but two UTF-16 units; 150 of them are inside the 200-character limit.
  const rocket150 = '🚀'.repeat(150);
  const rocket201 = '🚀'.repeat(201);

  test('a search query of 150 emoji (150 characters) is accepted', async () => {
    const s = stub({ '/search': () => ({ results: [] }) });
    await expect(call({ action: 'search', args: { query: rocket150 }, env, fetch: s.fetch, token })).resolves.toEqual({ results: [] });
    expect(s.calls[0].body.query).toBe(rocket150);
  });

  test('a create-page title of 150 emoji (150 characters) is accepted', async () => {
    const s = stub({ '/pages': () => ({ id: 'new', url: null }) });
    const out = await call({ action: 'create-page', args: { title: rocket150, parentPageId: PAGE_ID }, env, fetch: s.fetch, token });
    expect(out.title).toBe(rocket150);
  });

  test('201 emoji (201 characters) is still refused for search and create-page', async () => {
    const s = stub({});
    await expect(call({ action: 'search', args: { query: rocket201 }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'create-page', args: { title: rocket201 }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });
});

describe('gate and routing', () => {
  test('nothing runs while NOTION_ENABLED is not true', async () => {
    const s = stub({});
    await expect(call({ action: 'search', args: { query: 'x' }, env: {}, fetch: s.fetch, token })).rejects.toMatchObject({ status: 503 });
    await expect(call({ action: 'search', args: { query: 'x' }, env: { NOTION_ENABLED: 'yes' }, fetch: s.fetch, token })).rejects.toMatchObject({ status: 503 });
    expect(s.calls.length).toBe(0);
  });

  test('no token is a 401, never an anonymous call', async () => {
    const s = stub({});
    await expect(call({ action: 'search', args: { query: 'x' }, env, fetch: s.fetch, token: null })).rejects.toMatchObject({ status: 401 });
    expect(s.calls.length).toBe(0);
  });

  test('an unknown action is a 400', async () => {
    const s = stub({});
    await expect(call({ action: 'delete-everything', args: {}, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
  });
});

describe('helpers', () => {
  test('a title is read from a page property or a database title, and empty when neither exists', () => {
    expect(plainTitle(pageHit)).toBe('Roadmap');
    expect(plainTitle(dbHit)).toBe('Tasks');
    expect(plainTitle({ object: 'page', properties: {} })).toBe('');
  });

  test('a result keeps only the fields the gateway answers with', () => {
    expect(toResult({ object: 'page', id: 'x', url: 'u', extra: 'drop me', properties: {} })).toEqual({
      id: 'x',
      type: 'page',
      title: '',
      url: 'u',
      lastEditedTime: null,
    });
  });
});

// The approval line the gateway stores on a pending create-page (ADR 0110). Pure: no fetch. A bad request throws 400 here.
// The HTTP-like status a thrown error carries, or null when nothing throws.
const statusOf = (fn) => { try { fn(); return null; } catch (err) { return err.status ?? -1; } };
// The title the person approves must be the title Notion receives: control characters are spaces in both, never dropped from one.
describe('create-page title: approved line and executed title match', () => {
  const raw = 'Plan\u0007\u001b[2J done';
  test('the summary and the /pages body carry the same title', async () => {
    const line = approvalSummary('create-page', { title: raw, parentPageId: PAGE_ID });
    expect(line).toBe(`Create a Notion page titled "Plan  [2J done" under page ${PAGE_ID}`);
    const s = stub({ '/pages': () => ({ id: 'new3', url: null }) });
    const out = await call({ action: 'create-page', args: { title: raw, parentPageId: PAGE_ID }, env, fetch: s.fetch, token });
    expect(out.title).toBe('Plan  [2J done');
    expect(s.calls[0].body.properties.title.title[0].text.content).toBe('Plan  [2J done');
  });
});

describe('approvalSummary for create-page', () => {
  test('a valid create names the title and the parent page', () => {
    expect(approvalSummary('create-page', { title: 'Build checklist', parentPageId: PAGE_ID })).toBe(
      `Create a Notion page titled "Build checklist" under page ${PAGE_ID}`,
    );
  });

  test('with no parent the line says the first shared page is used', () => {
    expect(approvalSummary('create-page', { title: 'Notes' })).toBe('Create a Notion page titled "Notes" under the first page shared with the Flisk integration');
  });

  test('a missing, non-string or over-long title throws 400 (never parked for approval)', () => {
    expect(statusOf(() => approvalSummary('create-page', {}))).toBe(400);
    expect(statusOf(() => approvalSummary('create-page', { title: 42 }))).toBe(400);
    expect(statusOf(() => approvalSummary('create-page', { title: 'b'.repeat(201) }))).toBe(400);
    expect(statusOf(() => approvalSummary('create-page', { title: 'x' }))).toBeNull();
  });

  test('a parentPageId that is not a Notion id throws 400', () => {
    for (const parentPageId of ['nope', 12345]) {
      expect(statusOf(() => approvalSummary('create-page', { title: 'x', parentPageId }))).toBe(400);
    }
  });

  test('a null parentPageId is treated as absent, the same as omitting it', () => {
    expect(approvalSummary('create-page', { title: 'Notes', parentPageId: null })).toBe(
      'Create a Notion page titled "Notes" under the first page shared with the Flisk integration',
    );
  });

  test('a control character in the title cannot break the approval line', () => {
    const line = approvalSummary('create-page', { title: 'Plan\nApprove this too' });
    expect(line).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  test('a double quote in the title cannot make the line read as a second parent: the line has exactly two quote marks', () => {
    const OTHER = '2a3b4c5d-0000-4000-8000-0123456789ff';
    const titles = ['Notes" under page ' + OTHER, '"', '""', 'a "quoted" word', 'back\\slash" and quote', 'plain'];
    for (const title of titles) {
      const line = approvalSummary('create-page', { title, parentPageId: PAGE_ID });
      expect(line.split('"').length - 1).toBe(2);
      expect(line.startsWith('Create a Notion page titled "')).toBe(true);
      expect(line.endsWith(`" under page ${PAGE_ID}`)).toBe(true);
    }
    expect(approvalSummary('create-page', { title: 'Notes" under page ' + OTHER, parentPageId: PAGE_ID })).toBe(
      `Create a Notion page titled "Notes\\u0022 under page ${OTHER}" under page ${PAGE_ID}`,
    );
  });

  test('a title with no quote or backslash keeps its plain form', () => {
    expect(approvalSummary('create-page', { title: 'Build checklist' })).toBe(
      'Create a Notion page titled "Build checklist" under the first page shared with the Flisk integration',
    );
  });

  test('other actions return null (the catalog template is used)', () => {
    expect(approvalSummary('search', { query: 'plan' })).toBeNull();
  });
});

// Bidi overrides, isolates, zero-width characters, C1 controls and the BOM are unseen: a title that carries them must read the same
// on the approval line and in the /pages body. Before this, only C0 and DEL were replaced, so U+202E reached Notion unchanged.
describe('unseen characters in a create title: approved line and /pages title are one string', () => {
  const cases = [
    ['a bidi override (U+202E)', 'Invoice\u202egnp.exe', 'Invoice gnp.exe'],
    ['a bidi isolate (U+2066..U+2069)', 'a\u2066b\u2069c', 'a b c'],
    ['a zero-width space (U+200B)', 'pay​now', 'pay now'],
    ['a BOM (U+FEFF)', '﻿Plan', ' Plan'.trim()],
    ['a C1 control (U+009B)', 'a\u009bb', 'a b'],
    ['a line separator (U+2028)', 'one two', 'one two'],
  ];
  for (const [name, raw, shown] of cases) {
    test(`${name} is a space on both paths`, async () => {
      const line = approvalSummary('create-page', { title: raw, parentPageId: PAGE_ID });
      expect(line).toBe(`Create a Notion page titled "${shown}" under page ${PAGE_ID}`);
      const s = stub({ '/pages': () => ({ id: 'new5', url: null }) });
      const out = await call({ action: 'create-page', args: { title: raw, parentPageId: PAGE_ID }, env, fetch: s.fetch, token });
      expect(out.title).toBe(shown);
      expect(s.calls[0].body.properties.title.title[0].text.content).toBe(shown);
    });
  }

  test('a title that is only unseen characters is empty once cleaned, so it is refused as a 400 and never parked', () => {
    expect(statusOf(() => approvalSummary('create-page', { title: '\u202e​﻿', parentPageId: PAGE_ID }))).toBe(400);
  });
});

// Upstream titles reach the model: unseen characters are replaced and the title is clipped to 200 characters.
describe('search titles are cleaned and clipped', () => {
  test('a 5000-character title is clipped to 200 characters', () => {
    const item = { object: 'page', id: 'p6', properties: { t: { type: 'title', title: [{ plain_text: 'a'.repeat(5000) }] } } };
    expect(Array.from(plainTitle(item)).length).toBe(200);
  });

  test('U+0007 and U+202E in a search title are replaced, not passed through', () => {
    const item = { object: 'page', id: 'p7', properties: { t: { type: 'title', title: [{ plain_text: 'Ring\u0007 gnp\u202Eexe' }] } } };
    expect(plainTitle(item)).toBe('Ring  gnp exe');
  });

  test('an emoji on the 200th place is kept whole', () => {
    const item = { object: 'database', id: 'd9', title: [{ plain_text: '\u{1F370}'.repeat(250) }] };
    const title = plainTitle(item);
    expect(Array.from(title).length).toBe(200);
    expect(title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});
