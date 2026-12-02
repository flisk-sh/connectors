// The GitHub App adapter's review-bot reads (get_pr_diff, get_collaborator_permission) and the webhook intake
// (handle_webhook). Fetch is stubbed; the App key is generated per run. Nothing here calls GitHub.
import { describe, expect, test } from 'bun:test';
import { call, handleWebhook, reviewCommand } from '../../src/adapters/github-app.js';

const INSTALL_TOKEN = 'ghs_installation_test_token';

async function appEnv() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
  return { GITHUB_APP_ID: '12345', GITHUB_APP_KEY: pem };
}

// handlers: "METHOD /path" -> () => {status, body, text}. A call with no handler fails the test.
function stub(handlers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || 'GET';
    calls.push({ method, path: u.pathname, init });
    const h = handlers[`${method} ${u.pathname}`];
    if (!h) throw new Error(`unexpected ${method} ${u.pathname}`);
    const out = h(u, init);
    if (out.text !== undefined) return new Response(out.text, { status: out.status ?? 200, headers: { 'content-type': 'text/plain' } });
    return new Response(out.body === undefined ? '' : JSON.stringify(out.body), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

const tokenOk = { 'POST /app/installations/77/access_tokens': () => ({ body: { token: INSTALL_TOKEN } }) };
const comment = (over = {}) => ({
  action: 'created',
  installation: { id: 77 },
  repository: { full_name: 'flisk-sh/chat', private: false },
  issue: { number: 12, state: 'open', pull_request: { url: 'x' } },
  comment: { body: '@flisk-chat review please', user: { login: 'alice', type: 'User' } },
  ...over,
});
const hook = (env, fetch, payload, event = 'issue_comment') => handleWebhook({ event, payload, env, fetchImpl: fetch });

describe('review-bot reads are not callable by a gateway caller', () => {
  // The gateway runs an adapter call with the caller's args; it never sets internal. A signed-in user with the read
  // scope naming another repo's installation must get no token and no diff.
  test('get_pr_diff and get_collaborator_permission from the gateway path are refused 501 before any GitHub request', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/flisk-sh/private-repo/pulls/1': () => ({ text: 'secret diff' }) });
    const callerArgs = { installation: 77, repo: 'flisk-sh/private-repo', number: 1 };
    await expect(call({ action: 'get_pr_diff', args: callerArgs, env, fetch: s.fetch })).rejects.toMatchObject({ status: 501 });
    await expect(call({ action: 'get_collaborator_permission', args: { installation: 77, repo: 'flisk-sh/private-repo', login: 'alice' }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 501 });
    await expect(call({ internal: false, action: 'get_pr_diff', args: callerArgs, env, fetch: s.fetch })).rejects.toMatchObject({ status: 501 });
    expect(s.calls.length).toBe(0);
  });

  test('the internal review path still reads the diff', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/a/b/pulls/3': () => ({ text: 'diff ok' }) });
    expect(await call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: 'a/b', number: 3 }, env, fetch: s.fetch })).toEqual({ diff: 'diff ok', truncated: false });
  });
});

describe('get_pr_diff', () => {
  test('reads the diff as the App and says when it was cut', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/a/b/pulls/3': () => ({ text: 'diff --git a b\n+ok\n' }) });
    expect(await call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: 'a/b', number: 3 }, env, fetch: s.fetch })).toEqual({ diff: 'diff --git a b\n+ok\n', truncated: false });
    expect(s.calls[1].init.headers.accept).toBe('application/vnd.github.v3.diff');
    const big = 'x'.repeat(200_001);
    const s2 = stub({ ...tokenOk, 'GET /repos/a/b/pulls/3': () => ({ text: big }) });
    const out = await call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: 'a/b', number: 3 }, env, fetch: s2.fetch });
    expect(out.diff.length).toBe(200_000);
    expect(out.truncated).toBe(true);
  });

  test('the cut counts characters, so an emoji is never split into a lone surrogate', async () => {
    const env = await appEnv();
    // 'a' then 199999 'a' and one emoji (U+1F600) then 'b': 200001 characters, 200002 UTF-16 units.
    // A cut in UTF-16 units to 200000 would end on a lone high surrogate. The cut must keep 200000 characters, ending in the emoji.
    const text = 'a'.repeat(199_999) + '\u{1F600}' + 'b';
    const s = stub({ ...tokenOk, 'GET /repos/a/b/pulls/3': () => ({ text }) });
    const out = await call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: 'a/b', number: 3 }, env, fetch: s.fetch });
    expect(Array.from(out.diff).length).toBe(200_000);
    expect(out.diff.endsWith('\u{1F600}')).toBe(true);
    const last = out.diff.charCodeAt(out.diff.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    expect(out.truncated).toBe(true);
  });

  test('the reported emoji diff under the character limit comes back whole and untruncated', async () => {
    const env = await appEnv();
    const text = 'a' + '\u{1F600}'.repeat(100_000);
    const s = stub({ ...tokenOk, 'GET /repos/a/b/pulls/3': () => ({ text }) });
    expect(await call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: 'a/b', number: 3 }, env, fetch: s.fetch })).toEqual({ diff: text, truncated: false });
  });

  test('an upstream refusal is an error; bad input is refused before any request', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/a/b/pulls/3': () => ({ status: 404 }) });
    await expect(call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: 'a/b', number: 3 }, env, fetch: s.fetch })).rejects.toThrow(/answered 404/);
    const none = stub({});
    await expect(call({ internal: true, action: 'get_pr_diff', args: { installation: 77, repo: '../x', number: 3 }, env, fetch: none.fetch })).rejects.toMatchObject({ status: 400 });
    expect(none.calls.length).toBe(0);
  });
});

describe('get_collaborator_permission', () => {
  test('returns the permission GitHub reports', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/a/b/collaborators/alice/permission': () => ({ body: { permission: 'write' } }) });
    expect(await call({ internal: true, action: 'get_collaborator_permission', args: { installation: 77, repo: 'a/b', login: 'alice' }, env, fetch: s.fetch })).toEqual({ permission: 'write' });
  });

  test('404 from GitHub means not a collaborator: permission none, not an error', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/a/b/collaborators/eve/permission': () => ({ status: 404 }) });
    expect(await call({ internal: true, action: 'get_collaborator_permission', args: { installation: 77, repo: 'a/b', login: 'eve' }, env, fetch: s.fetch })).toEqual({ permission: 'none' });
  });

  test('a login that is not a GitHub login is refused before any request', async () => {
    const env = await appEnv();
    const s = stub({});
    for (const login of ['../x', '-dash', 'a'.repeat(40), '', undefined]) {
      await expect(call({ internal: true, action: 'get_collaborator_permission', args: { installation: 77, repo: 'a/b', login }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.calls.length).toBe(0);
  });
});

describe('handle_webhook intake', () => {
  test('a review command from a writer is accepted; only the token and the permission are read, nothing is posted', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/flisk-sh/chat/collaborators/alice/permission': () => ({ body: { permission: 'maintain' } }) });
    const out = await hook(env, s.fetch, comment());
    expect(out).toEqual({ accepted: 'review', repo: 'flisk-sh/chat', number: 12, installation: 77, sender: 'alice', private: false, run: false });
    expect(s.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /app/installations/77/access_tokens',
      'GET /repos/flisk-sh/chat/collaborators/alice/permission',
    ]);
  });

  test('"review run" is accepted with run true; the match is case-insensitive and whitespace-tolerant', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/flisk-sh/chat/collaborators/alice/permission': () => ({ body: { permission: 'admin' } }) });
    const out = await hook(env, s.fetch, comment({ comment: { body: 'thanks, @Flisk-Chat   REVIEW   RUN', user: { login: 'alice', type: 'User' } } }));
    expect(out).toMatchObject({ accepted: 'review run', run: true });
  });

  test('a comment from someone with read access is ignored after the permission check', async () => {
    const env = await appEnv();
    const s = stub({ ...tokenOk, 'GET /repos/flisk-sh/chat/collaborators/alice/permission': () => ({ body: { permission: 'read' } }) });
    expect(await hook(env, s.fetch, comment())).toEqual({ ignored: 'no write access' });
    const s2 = stub({ ...tokenOk, 'GET /repos/flisk-sh/chat/collaborators/alice/permission': () => ({ status: 404 }) });
    expect(await hook(env, s2.fetch, comment())).toEqual({ ignored: 'no write access' });
  });

  test('deliveries that do not ask for a review are ignored with no network call', async () => {
    const env = await appEnv();
    const none = stub({});
    const cases = [
      [{}, 'pull_request', 'event not handled'],
      [comment({ action: 'edited' }), 'issue_comment', 'not a new comment'],
      [comment({ issue: { number: 12, state: 'open' } }), 'issue_comment', 'not a pull request'],
      [comment({ issue: { number: 12, state: 'closed', pull_request: { url: 'x' } } }), 'issue_comment', 'pull request is closed'],
      [comment({ comment: { body: '@flisk-chat review', user: { login: 'bot', type: 'Bot' } } }), 'issue_comment', 'bot comment'],
      [comment({ comment: { body: 'nice work, reviewers', user: { login: 'alice', type: 'User' } } }), 'issue_comment', 'no review command'],
      [comment({ comment: { body: '@flisk-chat auto on', user: { login: 'alice', type: 'User' } } }), 'issue_comment', 'auto_repos store is not bound'],
      [comment({ installation: undefined }), 'issue_comment', 'no App installation'],
    ];
    for (const [payload, event, reason] of cases) {
      expect(await hook(env, none.fetch, payload, event)).toEqual({ ignored: reason });
    }
    expect(none.calls.length).toBe(0);
  });
});

describe('the review command is found in linear time', () => {
  // A single comment body of "@chat " repeated (up to GitHub's 65,536-character limit) with no command in it. The old
  // lazy-gap regex took about 600 ms on this per delivery; the scan takes well under a millisecond.
  test('a long line of mentions with no command is ignored quickly, with no network call', async () => {
    const env = await appEnv();
    const none = stub({});
    const body = '@chat '.repeat(11000).slice(0, 65000);
    const started = performance.now();
    expect(await hook(env, none.fetch, comment({ comment: { body, user: { login: 'alice', type: 'User' } } }))).toEqual({ ignored: 'no review command' });
    expect(performance.now() - started).toBeLessThan(200);
    expect(none.calls.length).toBe(0);
  });

  test('a command at the end of a long line of mentions is still found', () => {
    const body = '@chat '.repeat(11000).slice(0, 65000) + ' review run';
    const started = performance.now();
    expect(reviewCommand(body)).toBe('review run');
    expect(performance.now() - started).toBeLessThan(200);
  });

  test('the command is the same as the old lazy-gap rule on the cases that define it', () => {
    expect(reviewCommand('@chat hi\n@chat review')).toBe('review');
    expect(reviewCommand('@chat hi @chat review')).toBe('review');
    expect(reviewCommand('(@chat auto off)')).toBe('auto off');
    expect(reviewCommand('@Flisk-Chat   REVIEW   RUN')).toBe('REVIEW   RUN');
    expect(reviewCommand('@chat auto\nreview')).toBeNull();
    expect(reviewCommand('x@chat review')).toBeNull();
    expect(reviewCommand('@chatx review')).toBeNull();
    expect(reviewCommand('review without a mention')).toBeNull();
    expect(reviewCommand('@chat review\nrun')).toBe('review\nrun');
  });
});
