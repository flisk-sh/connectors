// The GitHub OAuth adapter with a stubbed fetch: every catalog action (happy path, upstream error, refusals) and the
// catalog itself. Nothing here reaches the network; the token is a test value.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { call } from '../../src/adapters/github.js';

const TOKEN = 'gho_test_token_only';
const CATALOG = JSON.parse(readFileSync(new URL('../../../connectors/github.json', import.meta.url), 'utf8'));

// A fetch stub keyed by "METHOD pathname". A handler returns {status, body}. Every request is recorded.
function stub(handlers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || 'GET';
    calls.push({ method, url: u, init });
    const h = handlers[`${method} ${u.pathname}`];
    if (!h) throw new Error(`unexpected ${method} ${u.pathname}`);
    const out = h(u, init);
    return new Response(out.body === undefined ? '' : JSON.stringify(out.body), {
      status: out.status ?? 200,
      headers: { 'content-type': 'application/json', ...(out.headers || {}) },
    });
  };
  return { fetch, calls };
}

const viewer = { login: 'AnnDev' };
const item = (repo, number, extra = {}) => ({
  number,
  title: `Title ${number}`,
  html_url: `https://github.com/${repo}/pull/${number}`,
  repository_url: `https://api.github.com/repos/${repo}`,
  draft: false,
  state: 'open',
  updated_at: '2026-11-30T10:00:00Z',
  ...extra,
});

const pull = {
  number: 12,
  title: 'Fix the thing',
  html_url: 'https://github.com/flisk-sh/chat/pull/12',
  state: 'open',
  merged: false,
  draft: false,
  user: { login: 'ann' },
  base: { ref: 'main' },
  head: { ref: 'fix', sha: 'abc123' },
  labels: [{ name: 'bug' }],
  additions: 10,
  deletions: 2,
  changed_files: 3,
  comments: 1,
  review_comments: 4,
  updated_at: '2026-11-30T10:00:00Z',
  body: 'Short body',
};

const checkRuns = {
  check_runs: [
    { status: 'completed', conclusion: 'success' },
    { status: 'completed', conclusion: 'failure' },
    { status: 'in_progress', conclusion: null },
  ],
};

describe('catalog', () => {
  test('the connector signs in with a registered app, and only save_change writes', () => {
    expect(CATALOG.kind).toBe('oauth');
    expect(CATALOG.oauth).toMatchObject({ app: 'GITHUB_CODE', maxDays: 30, pkce: 'S256' });
    expect(CATALOG.oauth.scope).toBeUndefined();
    expect(CATALOG.capabilities.map((c) => c.id)).toEqual(['my_pull_requests', 'get_pull_request', 'get_issue', 'find_item_repo', 'list_files', 'read_file', 'save_change', 'git_credential']);
    expect(CATALOG.capabilities.filter((c) => c.access !== 'read').map((c) => c.id)).toEqual(['save_change']);
    expect(CATALOG.capabilities.filter((c) => c.agents === false).map((c) => c.id)).toEqual(['list_files', 'read_file', 'save_change']);
    expect(CATALOG.capabilities.find((c) => c.id === 'git_credential').returnsSecret).toBe(true);
  });
});

describe('my_pull_requests', () => {
  test('happy path: authored and review-requested lists, shaped as data', async () => {
    const s = stub({
      'GET /user': () => ({ body: viewer }),
      'GET /search/issues': (u) => ({
        body: { items: u.searchParams.get('q').includes('review-requested') ? [item('a/b', 3)] : [item('flisk-sh/chat', 12, { draft: true })] },
      }),
    });
    const out = await call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: s.fetch });
    expect(out.login).toBe('AnnDev');
    expect(out.authored).toEqual([
      { repo: 'flisk-sh/chat', number: 12, title: 'Title 12', url: 'https://github.com/flisk-sh/chat/pull/12', draft: true, state: 'open', updatedAt: '2026-11-30T10:00:00Z' },
    ]);
    expect(out.reviewRequested[0].repo).toBe('a/b');
    const queries = s.calls.filter((c) => c.url.pathname === '/search/issues').map((c) => c.url.searchParams.get('q'));
    expect(queries).toEqual(['is:pr is:open author:AnnDev', 'is:pr is:open review-requested:AnnDev']);
  });

  test('every request carries the user token, and redirects are refused', async () => {
    const s = stub({ 'GET /user': () => ({ body: viewer }), 'GET /search/issues': () => ({ body: { items: [] } }) });
    await call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: s.fetch });
    expect(s.calls.every((c) => c.init.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(s.calls.every((c) => c.init.redirect === 'manual')).toBe(true);
  });

  test('upstream error on the authored search is a plain Error (the gateway answers 502)', async () => {
    const s = stub({ 'GET /user': () => ({ body: viewer }), 'GET /search/issues': () => ({ status: 500 }) });
    const err = await call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: s.fetch }).catch((e) => e);
    expect(err.message).toMatch(/could not answer just now \(500\)/);
    expect(err.status).toBeUndefined();
  });

  test('a failed review-requested search leaves that list empty, the authored list still answers', async () => {
    const s = stub({
      'GET /user': () => ({ body: viewer }),
      'GET /search/issues': (u) => (u.searchParams.get('q').includes('review-requested') ? { status: 503 } : { body: { items: [item('a/b', 1)] } }),
    });
    const out = await call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: s.fetch });
    expect(out.authored.length).toBe(1);
    expect(out.reviewRequested).toEqual([]);
  });

  test('a token GitHub refuses is thrown with status 401, so the gateway can refresh once', async () => {
    const s = stub({ 'GET /user': () => ({ status: 401 }) });
    await expect(call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 401 });
  });

  test('without a token nothing is sent upstream', async () => {
    const s = stub({});
    await expect(call({ action: 'my_pull_requests', args: {}, token: '', fetch: s.fetch })).rejects.toMatchObject({ status: 401 });
    expect(s.calls.length).toBe(0);
  });
});

describe('get_pull_request', () => {
  test('happy path: the pull request with check-run totals of its head commit', async () => {
    const s = stub({
      'GET /repos/flisk-sh/chat/pulls/12': () => ({ body: pull }),
      'GET /repos/flisk-sh/chat/commits/abc123/check-runs': () => ({ body: checkRuns }),
    });
    const out = await call({ action: 'get_pull_request', args: { repo: 'flisk-sh/chat', number: 12 }, token: TOKEN, fetch: s.fetch });
    expect(out).toMatchObject({
      repo: 'flisk-sh/chat',
      number: 12,
      title: 'Fix the thing',
      state: 'open',
      author: 'ann',
      base: 'main',
      head: 'fix',
      labels: ['bug'],
      additions: 10,
      deletions: 2,
      changedFiles: 3,
      comments: 1,
      reviewComments: 4,
      body: 'Short body',
      bodyTruncated: false,
      checks: { passing: 1, failing: 1, running: 1 },
    });
  });

  test('a merged pull request reports merged, and no check runs gives checks null', async () => {
    const s = stub({
      'GET /repos/a/b/pulls/2': () => ({ body: { ...pull, merged: true, state: 'closed', head: { ref: 'x', sha: 'zzz' } } }),
      'GET /repos/a/b/commits/zzz/check-runs': () => ({ body: { check_runs: [] } }),
    });
    const out = await call({ action: 'get_pull_request', args: { repo: 'a/b', number: '2' }, token: TOKEN, fetch: s.fetch });
    expect(out.state).toBe('merged');
    expect(out.checks).toBeNull();
  });

  test('a long body is cut and flagged', async () => {
    const s = stub({
      'GET /repos/a/b/pulls/2': () => ({ body: { ...pull, body: 'x'.repeat(1500), head: {} } }),
    });
    const out = await call({ action: 'get_pull_request', args: { repo: 'a/b', number: 2 }, token: TOKEN, fetch: s.fetch });
    expect(out.body.length).toBe(1000);
    expect(out.bodyTruncated).toBe(true);
    expect(out.checks).toBeNull();
  });

  test('a cut never splits an emoji: body and title are cut by code point, not UTF-16 unit', async () => {
    const s = stub({
      'GET /repos/a/b/pulls/3': () => ({ body: { ...pull, title: 'T'.repeat(199) + '😀tail', body: 'a'.repeat(999) + '😀tail', head: {} } }),
    });
    const out = await call({ action: 'get_pull_request', args: { repo: 'a/b', number: 3 }, token: TOKEN, fetch: s.fetch });
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    expect(lone.test(out.body)).toBe(false);
    expect(lone.test(out.title)).toBe(false);
    expect(out.body).toBe('a'.repeat(999) + '😀');
    expect(out.bodyTruncated).toBe(true);
    expect(out.title).toBe('T'.repeat(199) + '😀');
    expect(JSON.stringify(out)).not.toMatch(/\\ud[89a-f][0-9a-f]{2}(?!\\udc)/i);
  });

  test('upstream 404 says the repository was not found, with status 404 (the gateway passes it to the caller, not 502)', async () => {
    const s = stub({ 'GET /repos/a/b/pulls/9': () => ({ status: 404 }) });
    const err = await call({ action: 'get_pull_request', args: { repo: 'a/b', number: 9 }, token: TOKEN, fetch: s.fetch }).catch((e) => e);
    expect(err.message).toMatch(/a\/b#9 was not found/);
    expect(err.status).toBe(404);
  });

  test('upstream 404 on an issue is status 404 too', async () => {
    const s = stub({ 'GET /repos/a/b/issues/9': () => ({ status: 404 }) });
    await expect(call({ action: 'get_issue', args: { repo: 'a/b', number: 9 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 404 });
  });

  test('an upstream rate limit is status 429, so the gateway answers 429 (a plain 403 is a refusal, tested below)', async () => {
    const s = stub({ 'GET /repos/a/b/pulls/9': () => ({ status: 429 }) });
    await expect(call({ action: 'get_pull_request', args: { repo: 'a/b', number: 9 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 429 });
  });

  test('upstream 500 is an error, not a partial answer', async () => {
    const s = stub({ 'GET /repos/a/b/pulls/9': () => ({ status: 500 }) });
    await expect(call({ action: 'get_pull_request', args: { repo: 'a/b', number: 9 }, token: TOKEN, fetch: s.fetch })).rejects.toThrow(/could not answer/);
  });

  test('bad repo, bad number, and a dot segment are refused 400 before any request', async () => {
    const s = stub({});
    await expect(call({ action: 'get_pull_request', args: { repo: 'nope', number: 1 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'get_pull_request', args: { repo: '../x/y', number: 1 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'get_pull_request', args: { repo: 'a/..', number: 1 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'get_pull_request', args: { repo: 'a/b', number: 0 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'get_pull_request', args: { repo: 'a/b', number: 12345678 }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });
});

describe('get_issue', () => {
  test('happy path: an issue, and a number that is a pull request says so', async () => {
    const s = stub({
      'GET /repos/a/b/issues/7': () => ({
        body: { number: 7, title: 'Broken', html_url: 'https://github.com/a/b/issues/7', state: 'open', user: { login: 'bo' }, labels: [{ name: 'p1' }], comments: 2, updated_at: 'x', body: 'Details', pull_request: undefined },
      }),
    });
    const out = await call({ action: 'get_issue', args: { repo: 'a/b', number: 7 }, token: TOKEN, fetch: s.fetch });
    expect(out).toMatchObject({ repo: 'a/b', number: 7, title: 'Broken', author: 'bo', labels: ['p1'], comments: 2, isPullRequest: false, body: 'Details' });
    const pr = stub({ 'GET /repos/a/b/issues/8': () => ({ body: { number: 8, title: 'PR as issue', pull_request: {} } }) });
    expect((await call({ action: 'get_issue', args: { repo: 'a/b', number: 8 }, token: TOKEN, fetch: pr.fetch })).isPullRequest).toBe(true);
  });

  test('upstream error is an error', async () => {
    const s = stub({ 'GET /repos/a/b/issues/7': () => ({ status: 429 }) });
    await expect(call({ action: 'get_issue', args: { repo: 'a/b', number: 7 }, token: TOKEN, fetch: s.fetch })).rejects.toThrow(/limiting requests/);
  });

  test('bad input is refused 400', async () => {
    const s = stub({});
    await expect(call({ action: 'get_issue', args: { repo: 'a/b', number: 'x' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.calls.length).toBe(0);
  });
});

describe('find_item_repo', () => {
  const search = (items) => stub({ 'GET /user': () => ({ body: viewer }), 'GET /search/issues': () => ({ body: { items } }) });

  test('one repository carries the number', async () => {
    const s = search([item('a/b', 5), item('c/d', 6)]);
    expect(await call({ action: 'find_item_repo', args: { number: 5 }, token: TOKEN, fetch: s.fetch })).toEqual({ number: 5, repos: ['a/b'] });
    expect(s.calls[1].url.searchParams.get('q')).toBe('involves:AnnDev');
  });

  test('several repositories and none are both answers, the caller decides', async () => {
    const many = search([item('a/b', 5), item('c/d', 5)]);
    expect((await call({ action: 'find_item_repo', args: { number: '5' }, token: TOKEN, fetch: many.fetch })).repos).toEqual(['a/b', 'c/d']);
    const none = search([item('a/b', 6)]);
    expect(await call({ action: 'find_item_repo', args: { number: 5, kind: 'pr' }, token: TOKEN, fetch: none.fetch })).toEqual({ number: 5, repos: [] });
  });

  test('kind narrows the search; an unknown kind is refused', async () => {
    const s = search([]);
    await call({ action: 'find_item_repo', args: { number: 5, kind: 'issue' }, token: TOKEN, fetch: s.fetch });
    expect(s.calls[1].url.searchParams.get('q')).toBe('involves:AnnDev is:issue');
    await expect(call({ action: 'find_item_repo', args: { number: 5, kind: 'repo' }, token: TOKEN, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
  });

  test('upstream error is an error', async () => {
    const s = stub({ 'GET /user': () => ({ body: viewer }), 'GET /search/issues': () => ({ status: 502 }) });
    await expect(call({ action: 'find_item_repo', args: { number: 5 }, token: TOKEN, fetch: s.fetch })).rejects.toThrow(/could not answer/);
  });

  test('a number on a later page of hits is found (the search is paged, not only the first 100)', async () => {
    // 150 hits in total: the number 777 is hit 120, on the second page.
    const hits = Array.from({ length: 150 }, (_, i) => item('a/b', i === 119 ? 777 : 1000 + i));
    const s = stub({
      'GET /user': () => ({ body: viewer }),
      'GET /search/issues': (u) => {
        const page = Number(u.searchParams.get('page') || 1);
        return { body: { total_count: hits.length, items: hits.slice((page - 1) * 100, page * 100) } };
      },
    });
    const out = await call({ action: 'find_item_repo', args: { number: 777 }, token: TOKEN, fetch: s.fetch });
    expect(out).toEqual({ number: 777, repos: ['a/b'] });
    expect(s.calls.filter((c) => c.url.pathname === '/search/issues').map((c) => c.url.searchParams.get('page'))).toEqual(['1', '2']);
  });

  test('when the search has more hits than it reads, the answer says it may be incomplete', async () => {
    // GitHub reports 1,500 hits; the adapter reads at most 1,000 (ten pages of 100), so zero repos is not proof of no match.
    const s = stub({
      'GET /user': () => ({ body: viewer }),
      'GET /search/issues': () => ({ body: { total_count: 1500, items: Array.from({ length: 100 }, (_, i) => item('a/b', 2000 + i)) } }),
    });
    const out = await call({ action: 'find_item_repo', args: { number: 5 }, token: TOKEN, fetch: s.fetch });
    expect(out).toEqual({ number: 5, repos: [], incomplete: true });
    expect(s.calls.filter((c) => c.url.pathname === '/search/issues').length).toBe(10);
  });

  test('a complete search says nothing about incompleteness', async () => {
    const s = search([item('a/b', 5)]);
    expect(await call({ action: 'find_item_repo', args: { number: 5 }, token: TOKEN, fetch: s.fetch })).toEqual({ number: 5, repos: ['a/b'] });
  });

  test('the catalog describes the query: involves, not only authored or assigned, and the cap', () => {
    const c = CATALOG.capabilities.find((x) => x.id === 'find_item_repo');
    expect(c.does).toMatch(/involve|commented|mentioned/i);
    expect(c.does).not.toMatch(/\bown pull requests and issues\b/);
    expect(c.does).toMatch(/1,000|incomplete/);
  });
});

describe('git_credential (internal only)', () => {
  test('returns the login, token and scope for a task computer', async () => {
    const s = stub({ 'GET /user': () => ({ body: viewer }) });
    expect(await call({ action: 'git_credential', args: {}, token: TOKEN, fetch: s.fetch })).toEqual({ login: 'AnnDev', token: TOKEN, scope: 'public_repo' });
  });

  test('a refused token is 401; upstream error is an error', async () => {
    await expect(call({ action: 'git_credential', args: {}, token: TOKEN, fetch: stub({ 'GET /user': () => ({ status: 401 }) }).fetch })).rejects.toMatchObject({ status: 401 });
    await expect(call({ action: 'git_credential', args: {}, token: TOKEN, fetch: stub({ 'GET /user': () => ({ status: 500 }) }).fetch })).rejects.toThrow(/could not answer/);
  });
});

describe('unknown actions', () => {
  test('an action the adapter does not know is refused 400', async () => {
    await expect(call({ action: 'delete_repo', args: {}, token: TOKEN, fetch: stub({}).fetch })).rejects.toMatchObject({ status: 400 });
  });
});

// A 200 whose body is not JSON (GitHub answering with an HTML page, say) is no answer: it must not read as "no items".
describe('a 200 search answer that is not JSON', () => {
  const badSearch = () => {
    const calls = [];
    const fetch = async (url, init = {}) => {
      const u = new URL(String(url));
      calls.push(u);
      if (u.pathname === '/user') return new Response(JSON.stringify(viewer), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('{not json', { status: 200, headers: { 'content-type': 'text/html' } });
    };
    return { fetch, calls };
  };

  test('my_pull_requests throws instead of answering an empty list', async () => {
    const s = badSearch();
    const err = await call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: s.fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/could not answer just now \(no answer\)/);
    expect(err.status).toBeUndefined();
  });

  test('find_item_repo throws instead of answering zero repos', async () => {
    const s = badSearch();
    const err = await call({ action: 'find_item_repo', args: { number: 42 }, token: TOKEN, fetch: s.fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/could not answer just now \(no answer\)/);
    expect(err.status).toBeUndefined();
  });
});

// Upstream failures keep their status for the gateway: a real rate limit is 429 with the retry-after GitHub sent, and a 403 that is
// not a rate limit is a refusal (403), never the "limiting requests" message.
describe('upstream failures keep their status', () => {
  const pr = (handler) => stub({ 'GET /repos/a/b/pulls/3': handler });
  const run = (s) => call({ action: 'get_pull_request', args: { repo: 'a/b', number: 3 }, token: TOKEN, fetch: s.fetch });

  test('429 is a rate limit with status 429 and the retry-after header', async () => {
    const err = await run(pr(() => ({ status: 429, headers: { 'retry-after': '30' } }))).catch((e) => e);
    expect(err).toMatchObject({ status: 429, retryAfter: '30' });
    expect(err.message).toMatch(/limiting requests/);
  });

  test('a 403 with the rate limit quota at zero is a rate limit (429)', async () => {
    const err = await run(pr(() => ({ status: 403, headers: { 'x-ratelimit-remaining': '0' } }))).catch((e) => e);
    expect(err).toMatchObject({ status: 429 });
    expect(err.message).toMatch(/limiting requests/);
  });

  test('a 403 with no rate limit signal is a refusal (403), not a wait-and-retry message', async () => {
    const err = await run(pr(() => ({ status: 403, headers: { 'x-ratelimit-remaining': '4990' } }))).catch((e) => e);
    expect(err).toMatchObject({ status: 403 });
    expect(err.message).not.toMatch(/limiting requests/);
    expect(err.message).toMatch(/refused access/);
  });
});

// A GitHub that never answers in time: fetch rejects with the timeout its AbortSignal.timeout raises. The caller gets the
// upstream timeout (a 504 status and its plain message), never the raw DOMException text.
describe('a GitHub call that times out', () => {
  const timingOut = async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  };

  test('get_pull_request throws a 504 "upstream timeout", not the raw DOMException text', async () => {
    const err = await call({ action: 'get_pull_request', args: { repo: 'flisk-sh/chat', number: 12 }, token: TOKEN, fetch: timingOut }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(504);
    expect(err.message).toBe('upstream timeout');
  });

  test('a user-initiated abort is the same upstream timeout', async () => {
    const abortingFetch = async () => {
      throw new DOMException('This operation was aborted', 'AbortError');
    };
    const err = await call({ action: 'my_pull_requests', args: {}, token: TOKEN, fetch: abortingFetch }).catch((e) => e);
    expect(err.status).toBe(504);
    expect(err.message).toBe('upstream timeout');
  });
});
