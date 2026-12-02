// The slack adapter with a stubbed fetch: every action, Slack's ok:false answers, 429, token refusals, channel resolution,
// the bot-token refusal for search, the disabled gate, and the gateway's refusal of a write without approval.
import { beforeEach, describe, expect, test } from 'bun:test';
import { approvalSummary, call, clearSlackCache } from '../../src/adapters/slack.js';
import { createCatalog } from '../../src/catalog.js';
import { CATALOG } from '../../src/catalog.generated.js';
import { transportOf } from '../../src/gateway.js';
import { appAuth, ENV, harness, NOW } from '../support.js';
import { saveGrant } from '../../src/vault.js';

const ENV_ON = { ...ENV, SLACK_ENABLED: 'true' };

const API = 'https://slack.com/api';
const env = { SLACK_ENABLED: 'true' };
const token = 'xoxp-user-token';
const ok = (body) => new Response(JSON.stringify({ ok: true, ...body }), { status: 200, headers: { 'content-type': 'application/json' } });
const notOk = (error) => new Response(JSON.stringify({ ok: false, error }), { status: 200, headers: { 'content-type': 'application/json' } });

// Routes by endpoint name; records every call (URL, method, headers, body).
function stub(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ url: String(url), path: u.pathname, params: u.searchParams, init });
    const key = u.pathname.replace('/api/', '');
    if (!routes[key]) throw new Error(`unexpected ${url}`);
    return routes[key](u, init);
  };
  return { fetch, calls, count: (path) => calls.filter((c) => c.path === `/api/${path}`).length };
}

beforeEach(() => clearSlackCache());

describe('search_messages', () => {
  test('happy path: the query, count and token are sent; matches are mapped', async () => {
    const s = stub({
      'search.messages': () =>
        ok({
          messages: {
            matches: [{ text: 'deploy done', username: 'ana', channel: { name: 'ops' }, ts: '1700000000.000100', permalink: 'https://x.slack.com/p1' }, { text: 'hi' }],
          },
        }),
    });
    const out = await call({ action: 'search_messages', args: { query: 'deploy' }, env, fetch: s.fetch, token });
    expect(out.messages).toEqual([
      { text: 'deploy done', user: 'ana', channel: 'ops', ts: '1700000000.000100', url: 'https://x.slack.com/p1' },
      { text: 'hi', user: null, channel: null, ts: null, url: null },
    ]);
    const c = s.calls[0];
    expect(c.init.headers.authorization).toBe(`Bearer ${token}`);
    expect(c.init.redirect).toBe('manual');
    expect(c.params.get('query')).toBe('deploy');
    expect(c.params.get('count')).toBe('10');
  });

  test('a text clipped at the 1000 limit never ends in a lone surrogate (cut by code point)', async () => {
    const s = stub({
      'search.messages': () => ok({ messages: { matches: [{ text: 'a'.repeat(999) + '\u{1F600}' + 'tail' }] } }),
    });
    const out = await call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token });
    const shown = out.messages[0].text;
    expect(Array.from(shown).length).toBe(1000);
    expect(shown).toBe('a'.repeat(999) + '\u{1F600}');
    const last = shown.charCodeAt(shown.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  });

  test('a count from 1 to 20 is sent; 0 or 21 is refused before any call', async () => {
    const s = stub({ 'search.messages': () => ok({ messages: { matches: [] } }) });
    await call({ action: 'search_messages', args: { query: 'x', count: 20 }, env, fetch: s.fetch, token });
    expect(s.calls[0].params.get('count')).toBe('20');
    await expect(call({ action: 'search_messages', args: { query: 'x', count: 21 }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'search_messages', args: { query: 'x', count: 0 }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(1);
  });

  test('an empty or over-long query is refused 400 before any call', async () => {
    const s = stub({});
    await expect(call({ action: 'search_messages', args: { query: '  ' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'search_messages', args: { query: 'x'.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('the query limit counts characters (code points), not UTF-16 units: 101 emoji are accepted, 201 are refused', async () => {
    const s = stub({ 'search.messages': () => ok({ messages: { matches: [] } }) });
    const emoji = '\u{1F600}';
    expect(emoji.length).toBe(2);
    await expect(call({ action: 'search_messages', args: { query: emoji.repeat(101) }, env, fetch: s.fetch, token })).resolves.toEqual({ messages: [] });
    expect(s.calls.length).toBe(1);
    await expect(call({ action: 'search_messages', args: { query: emoji.repeat(201) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(1);
  });

  test('a bot token is refused 400 for search, with no call', async () => {
    const s = stub({});
    await expect(call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token: 'xoxb-bot' })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('ok:false with a refused token is a 401 (the gateway refreshes or asks to reconnect)', async () => {
    const s = stub({ 'search.messages': () => notOk('invalid_auth') });
    await expect(call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 401 });
  });

  test('ok:false with any other error is a plain upstream error (502), never a success', async () => {
    const s = stub({ 'search.messages': () => notOk('fatal_error') });
    const err = await call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toContain('fatal_error');
  });

  test('HTTP 429 is a 429 that keeps the Retry-After delay, with no retry loop', async () => {
    const s = stub({ 'search.messages': () => new Response('', { status: 429, headers: { 'retry-after': '7' } }) });
    const err = await call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryAfter: '7' });
    expect(err.message).toContain('retry in 7 seconds');
    expect(s.calls.length).toBe(1);
  });

  test('HTTP 429 without a usable Retry-After is a 429 with an empty retryAfter', async () => {
    const s = stub({ 'search.messages': () => new Response('', { status: 429 }) });
    const err = await call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryAfter: '' });
  });

  test('a request that times out (AbortSignal.timeout) is a 504 saying Slack did not answer, not a 502 unreachable', async () => {
    const s = stub({ 'search.messages': () => { throw new DOMException('The operation timed out.', 'TimeoutError'); } });
    const err = await call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err.status).toBe(504);
    expect(err.message).toBe('Slack did not answer in time');
  });

  test('an aborted request is also a 504', async () => {
    const s = stub({ 'search.messages': () => { throw new DOMException('aborted', 'AbortError'); } });
    await expect(call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 504 });
  });

  test('any other network error is still a 502 unreachable', async () => {
    const s = stub({ 'search.messages': () => { throw new TypeError('fetch failed'); } });
    const err = await call({ action: 'search_messages', args: { query: 'x' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toBe('Slack unreachable');
  });

  test('a disabled adapter answers 503 and makes no call', async () => {
    const s = stub({});
    await expect(call({ action: 'search_messages', args: { query: 'x' }, env: {}, fetch: s.fetch, token })).rejects.toMatchObject({ status: 503 });
    expect(s.calls.length).toBe(0);
  });
});

describe('list_channels', () => {
  test('pages through conversations.list and honours limit', async () => {
    const s = stub({
      'conversations.list': (u) =>
        u.searchParams.get('cursor') === 'c2'
          ? ok({ channels: [{ id: 'C3', name: 'random' }], response_metadata: { next_cursor: '' } })
          : ok({ channels: [{ id: 'C1', name: 'general' }, { id: 'C2', name: 'ops' }], response_metadata: { next_cursor: 'c2' } }),
    });
    const out = await call({ action: 'list_channels', args: {}, env, fetch: s.fetch, token });
    expect(out.channels).toEqual([
      { id: 'C1', name: 'general' },
      { id: 'C2', name: 'ops' },
      { id: 'C3', name: 'random' },
    ]);
    expect(s.count('conversations.list')).toBe(2);
    const short = await call({ action: 'list_channels', args: { limit: 1 }, env, fetch: s.fetch, token });
    expect(short.channels).toEqual([{ id: 'C1', name: 'general' }]);
    expect(s.count('conversations.list')).toBe(2); // second answer comes from the cache
  });

  test('a limit outside 1 to 200 is refused 400', async () => {
    const s = stub({});
    await expect(call({ action: 'list_channels', args: { limit: 0 }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('an upstream error is a 502', async () => {
    const s = stub({ 'conversations.list': () => notOk('ratelimited') });
    await expect(call({ action: 'list_channels', args: {}, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 502 });
  });
});

describe('post_message', () => {
  test('a #name is resolved through the channel list, then posted by id', async () => {
    const s = stub({
      'conversations.list': () => ok({ channels: [{ id: 'C0OPS12345', name: 'ops' }], response_metadata: { next_cursor: '' } }),
      'chat.postMessage': () => ok({ channel: 'C0OPS12345', ts: '1700000001.000200' }),
    });
    const out = await call({ action: 'post_message', args: { channel: '#Ops', text: 'Deploy done' }, env, fetch: s.fetch, token });
    expect(out).toEqual({ channel: { id: 'C0OPS12345', name: 'ops' }, ts: '1700000001.000200' });
    const post = s.calls.find((c) => c.path === '/api/chat.postMessage');
    expect(post.init.method).toBe('POST');
    expect(post.init.headers.authorization).toBe(`Bearer ${token}`);
    expect(JSON.parse(post.init.body)).toEqual({ channel: 'C0OPS12345', text: 'Deploy done' });
  });

  test('a channel id is posted as it is, with no list call', async () => {
    const s = stub({ 'chat.postMessage': () => ok({ channel: 'C0123456789', ts: '1' }) });
    const out = await call({ action: 'post_message', args: { channel: 'C0123456789', text: 'hi' }, env, fetch: s.fetch, token });
    expect(out.channel).toEqual({ id: 'C0123456789', name: null });
    expect(s.count('conversations.list')).toBe(0);
  });

  test('an unknown channel name is refused 400 and nothing is posted', async () => {
    const s = stub({
      'conversations.list': () => ok({ channels: [{ id: 'C1', name: 'general' }], response_metadata: { next_cursor: '' } }),
      'chat.postMessage': () => ok({ ts: '1' }),
    });
    await expect(call({ action: 'post_message', args: { channel: '#nowhere', text: 'hi' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.count('chat.postMessage')).toBe(0);
  });

  test('the post_message text limit counts characters (code points): 4000 emoji are accepted, 4001 are refused', async () => {
    const s = stub({
      'conversations.list': () => ok({ channels: [{ id: 'C1', name: 'ops' }], response_metadata: { next_cursor: '' } }),
      'chat.postMessage': () => ok({ channel: 'C1', ts: '1.0' }),
    });
    const emoji = '\u{1F600}';
    await expect(call({ action: 'post_message', args: { channel: '#ops', text: emoji.repeat(4000) }, env, fetch: s.fetch, token })).resolves.toMatchObject({ ts: '1.0' });
    await expect(call({ action: 'post_message', args: { channel: '#ops', text: emoji.repeat(4001) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
  });

  test('a channel that is not a name or id, empty text, or text over 4000 characters is refused before any call', async () => {
    const s = stub({});
    await expect(call({ action: 'post_message', args: { channel: 'Not A Channel!', text: 'hi' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'post_message', args: { channel: '#ops', text: '' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'post_message', args: { channel: '#ops', text: 'x'.repeat(4001) }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });

  test('ok:false not_in_channel is a 400 with the Slack reason', async () => {
    const s = stub({ 'chat.postMessage': () => notOk('not_in_channel') });
    const err = await call({ action: 'post_message', args: { channel: 'C0123456789', text: 'hi' }, env, fetch: s.fetch, token }).catch((e) => e);
    expect(err.status).toBe(400);
    expect(err.message).toContain('not_in_channel');
  });

  test('ok:false invalid_auth is a 401 so the gateway can refresh or ask to reconnect', async () => {
    const s = stub({ 'chat.postMessage': () => notOk('token_revoked') });
    await expect(call({ action: 'post_message', args: { channel: 'C0123456789', text: 'hi' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 401 });
  });

  test('HTTP 500 from Slack is a 502', async () => {
    const s = stub({ 'chat.postMessage': () => new Response('oops', { status: 500 }) });
    await expect(call({ action: 'post_message', args: { channel: 'C0123456789', text: 'hi' }, env, fetch: s.fetch, token })).rejects.toMatchObject({ status: 502 });
  });
});

describe('catalog and gateway', () => {
  test('the catalog lists three actions with the right access, all through the adapter', () => {
    const access = Object.fromEntries(CATALOG.slack.capabilities.map((c) => [c.id, c.access]));
    expect(access).toEqual({ search_messages: 'read', list_channels: 'read', post_message: 'write' });
    const desc = createCatalog({ slack: CATALOG.slack }).get('slack');
    for (const cap of CATALOG.slack.capabilities) expect(transportOf(desc, cap)).toBe('adapter');
  });

  test('a write without approval is held as pending: the upstream is never called', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), slackOps(String(url))),
    });
    await saveGrant(h.db, ENV, 'alice', 'slack', { access: token, refresh: '', expires: null }, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'slack', action: 'post_message', args: { channel: '#ops', text: 'hi' } },
      { auth: await appAuth(['write']), env: ENV_ON },
    );
    expect(res.status).toBe(202);
    expect((await res.json()).pending.connector).toBe('slack');
    expect(calls.some((u) => u.includes('/api/chat.postMessage'))).toBe(false);
  });

  test('a pending post_message carries a readable summary that names the channel and the text', async () => {
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => slackOps(String(url)),
    });
    // A write with no Slack connection is refused before it is parked, so the test connects first.
    await saveGrant(h.db, ENV, 'alice', 'slack', { access: 'xoxb-test', refresh: '', expires: null }, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'slack', action: 'post_message', args: { channel: '#ops', text: 'Deploy done' } },
      { auth: await appAuth(['write']), env: ENV_ON },
    );
    expect(res.status).toBe(202);
    const { pending } = await res.json();
    expect(typeof pending.summary).toBe('string');
    expect(pending.summary).toContain('#ops');
    expect(pending.summary).toContain('Deploy done');
  });

  test('a read with no Slack grant is refused as not connected, with no upstream call', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), new Response('{}', { status: 200 })),
    });
    const res = await h.post(
      '/api/call',
      { connector: 'slack', action: 'search_messages', args: { query: 'deploy' } },
      { auth: await appAuth(['read']), env: ENV_ON },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('not_connected');
    expect(calls.length).toBe(0);
  });

  test('through the gateway a Slack 429 reaches the caller as a 429 with retry-after, not a 502', async () => {
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => {
        if (String(url).startsWith(`${API}/search.messages`)) return new Response('', { status: 429, headers: { 'retry-after': '7' } });
        throw new Error(`unexpected ${url}`);
      },
    });
    await saveGrant(h.db, ENV, 'alice', 'slack', { access: token, refresh: '', expires: null }, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'slack', action: 'search_messages', args: { query: 'deploy' } },
      { auth: await appAuth(['read']), env: ENV_ON },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('7');
    expect((await res.json()).message).toContain('retry in 7 seconds');
  });
});

describe('post_message is refused at call time, before any pending row', () => {
  const pendingRows = (h) => h.db.raw.query('SELECT id, action, status FROM pending').all();
  const bad = [
    ['empty text', { channel: '#ops', text: '' }],
    ['whitespace-only text', { channel: '#ops', text: '   ' }],
    ['text over 4000 characters', { channel: '#ops', text: 'x'.repeat(4001) }],
    ['text that is a number', { channel: '#ops', text: 42 }],
    ['a channel that is not a name or id', { channel: 'Ops!!', text: 'hi' }],
    ['a missing channel', { text: 'hi' }],
  ];
  for (const [label, args] of bad) {
    test(`${label} answers 400 and parks nothing`, async () => {
      const calls = [];
      const h = harness({
        catalog: createCatalog(CATALOG),
        fetch: async (url) => (calls.push(String(url)), new Response('{}', { status: 200 })),
      });
      const res = await h.post('/api/call', { connector: 'slack', action: 'post_message', args }, { auth: await appAuth(['write']) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('args');
      expect(pendingRows(h)).toEqual([]);
      expect(calls.length).toBe(0);
    });
  }
});

// The Slack answers the gateway's checkWrite needs: a channel list with #ops (C0OPS12345) and a post that succeeds.
function slackOps(url) {
  const path = new URL(url).pathname;
  if (path === '/api/conversations.list') return ok({ channels: [{ id: 'C0OPS12345', name: 'ops' }], response_metadata: { next_cursor: '' } });
  if (path === '/api/chat.postMessage') return ok({ channel: 'C0OPS12345', ts: '1' });
  return new Response('{}', { status: 200 });
}

describe('post_message: an unknown #channel is refused 400 at call time, before any row is parked (checkWrite)', () => {
  const pendingRows = (h) => h.db.raw.query('SELECT id, action, status FROM pending').all();

  test('a #name that is not a visible channel answers 400, parks nothing, and posts nothing', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), slackOps(String(url))),
    });
    await saveGrant(h.db, ENV, 'alice', 'slack', { access: token, refresh: '', expires: null }, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'slack', action: 'post_message', args: { channel: '#does-not-exist', text: 'hi' } },
      { auth: await appAuth(['write']), env: ENV_ON },
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('args');
    expect(pendingRows(h)).toEqual([]);
    expect(calls.some((u) => u.includes('/api/chat.postMessage'))).toBe(false);
  });

  test('a #name that is visible is parked (202) and the channel list was read at call time', async () => {
    const calls = [];
    const h = harness({
      catalog: createCatalog(CATALOG),
      fetch: async (url) => (calls.push(String(url)), slackOps(String(url))),
    });
    await saveGrant(h.db, ENV, 'alice', 'slack', { access: token, refresh: '', expires: null }, NOW);
    const res = await h.post(
      '/api/call',
      { connector: 'slack', action: 'post_message', args: { channel: '#ops', text: 'hi' } },
      { auth: await appAuth(['write']), env: ENV_ON },
    );
    expect(res.status).toBe(202);
    expect(calls.some((u) => u.includes('/api/conversations.list'))).toBe(true);
    expect(calls.some((u) => u.includes('/api/chat.postMessage'))).toBe(false);
  });
});

describe('approvalSummary for post_message', () => {
  test('names the channel and shows the text for a good call, with no network', () => {
    const line = approvalSummary('post_message', { channel: '#Ops', text: 'Deploy done' });
    expect(line).toContain('#ops');
    expect(line).toContain('Deploy done');
  });

  test('a long text is clipped by code point and says how long it is; newlines become spaces', () => {
    const line = approvalSummary('post_message', { channel: '#ops', text: 'a\nb' + '😀'.repeat(250) });
    expect(line).not.toContain('\n');
    expect(line).toContain('(253 characters)');
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  test('a channel id is named as it is', () => {
    expect(approvalSummary('post_message', { channel: 'C0123456789', text: 'hi' })).toContain('C0123456789');
  });

  test('bad text or channel throws 400', () => {
    try {
      approvalSummary('post_message', { channel: '#ops', text: '' });
      throw new Error('expected a 400');
    } catch (err) {
      expect(err.status).toBe(400);
    }
    try {
      approvalSummary('post_message', { channel: 'Ops!!', text: 'hi' });
      throw new Error('expected a 400');
    } catch (err) {
      expect(err.status).toBe(400);
    }
  });

  test('other actions have no approval line of their own', () => {
    expect(approvalSummary('search_messages', { query: 'x' })).toBeNull();
  });
});
