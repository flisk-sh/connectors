import { beforeEach, describe, expect, test } from 'bun:test';
import { forgetRules, isRules, judge, loadRules, RULES_URL, sift } from './ethics.js';
import live from '../ethics/rules.json';

const rules = {
  version: 1,
  trusted: { domains: ['good.org', 'flisk.sh', 'half.com'], archive: ['nasa'], github: ['Flisk-sh', 'someone/tool'] },
  anybody: ['app.good.org', '*.flisk.sh', 'half.com/forums'],
  blocked: { domains: ['bad.good.org', 'bad.com'], archive: ['junk'], github: ['spammer', 'flisk-sh/old'] },
};

describe('judge', () => {
  test.each([
    ['https://good.org/a', 'trusted'],
    ['http://docs.good.org', 'trusted'],
    ['https://GOOD.org./', 'trusted'],
    ['https://notgood.org', 'unknown'],
    ['https://good.org.evil.com', 'unknown'],
    ['https://good.org@evil.com/', 'unknown'],
    ['https://app.good.org/x', 'unknown'],
    ['https://a.app.good.org', 'unknown'],
    ['https://flisk.sh/', 'trusted'],
    ['https://someone.flisk.sh/', 'unknown'],
    ['https://half.com/docs', 'trusted'],
    ['https://half.com/Forums/1', 'unknown'],
    ['https://half.com/forums-guide', 'trusted'],
    ['https://bad.com/', 'blocked'],
    ['https://www.bad.com/', 'blocked'],
    ['https://bad.good.org/', 'blocked'],
  ])('%s is %s', (address, want) => expect(judge(address, rules)).toBe(want));

  test.each([
    ['https://github.com/flisk-sh/ship/issues', 'trusted'],
    ['https://github.com/flisk-sh', 'trusted'],
    ['https://github.com/flisk-shop/x', 'unknown'],
    ['https://github.com/someone/Tool.git', 'trusted'],
    ['https://github.com/someone/other', 'unknown'],
    ['https://github.com/', 'unknown'],
    ['https://github.com/Spammer/x', 'blocked'],
    ['https://spammer.github.io/', 'blocked'],
    ['https://raw.githubusercontent.com/spammer/x/main/a', 'blocked'],
    ['https://gist.github.com/spammer/123', 'blocked'],
    ['https://github.com/%73pammer/x', 'blocked'],
    ['https://github.com/orgs/spammer/repositories', 'blocked'],
    ['https://github.com/users/spammer/projects/1', 'blocked'],
    ['https://github.com/sponsors/spammer', 'blocked'],
    ['https://api.github.com/repos/spammer/x', 'blocked'],
    ['https://api.github.com/repos/someone/tool/issues', 'trusted'],
    ['https://codeload.github.com/spammer/x/zip/main', 'blocked'],
    ['https://media.githubusercontent.com/media/spammer/x/main/a', 'blocked'],
    ['https://gist.githubusercontent.com/spammer/1/raw', 'blocked'],
    ['https://github.com/%', 'unknown'],
    ['https://api.github.com/', 'unknown'],
    ['github:flisk-sh/old', 'blocked'],
    ['github:FLISK-SH/new', 'trusted'],
    ['github:nobody', 'unknown'],
    ['https://web.archive.org/web/2024/https://bad.com/x', 'blocked'],
    ['https://web.archive.org/web/2024id_/bad.com', 'blocked'],
    ['https://web.archive.org/web/2024/https:/bad.com', 'blocked'],
    ['https://web.archive.org/web/2024/https%3A%2F%2Fbad.com', 'blocked'],
    ['https://web.archive.org/web/2024/https://github.com/spammer/x', 'blocked'],
    ['https://web.archive.org/web/2024/https://good.org/', 'unknown'],
    ['https://cdn.jsdelivr.net/gh/spammer/x@1.0/a.js', 'blocked'],
    ['https://fastly.jsdelivr.net/gh/flisk-sh/old/a.js', 'blocked'],
    ['https://cdn.jsdelivr.net/gh/flisk-sh/ship/a.js', 'unknown'],
    ['https://cdn.jsdelivr.net/npm/spammer', 'unknown'],
  ])('GitHub is judged by its account: %s is %s', (address, want) => expect(judge(address, rules)).toBe(want));

  test('a collection of the Archive is judged by its name', () => {
    expect(['archive:nasa', 'archive:junk', 'archive:nasa2'].map((x) => judge(x, rules))).toEqual(['trusted', 'blocked', 'unknown']);
  });

  test('what cannot be read is unknown, never trusted', () => {
    for (const x of [undefined, null, '', 'good.org', 'javascript:good.org', 'ftp://good.org/', {}, 'github:', 'https://']) expect(judge(x, rules)).toBe('unknown');
  });
});

test('sift puts trusted first, keeps the order inside each group and drops what is blocked', () => {
  const urls = ['https://new.com/1', 'https://good.org/1', 'https://bad.com/', 'https://new.com/2', 'https://good.org/2'];
  expect(sift(urls.map((url) => ({ url })), rules).map((r) => r.url)).toEqual(['https://good.org/1', 'https://good.org/2', 'https://new.com/1', 'https://new.com/2']);
});

describe('loadRules', () => {
  beforeEach(forgetRules);
  const copy = live;
  const answer = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });

  test('reads the live list and asks again only after five minutes', async () => {
    let asked = 0, time = 0;
    const fetch = async (url) => { asked++; expect(url).toBe(RULES_URL); return new Response(JSON.stringify(rules)); };
    const now = () => time;
    expect(await loadRules(fetch, copy, { now })).toEqual(rules);
    time = 299_999;
    await loadRules(fetch, copy, { now });
    expect(asked).toBe(1);
    time = 300_000;
    await loadRules(fetch, copy, { now });
    expect(asked).toBe(2);
  });

  test.each([
    ['an error', answer({}, 500)],
    ['something that is not a list', answer({ version: 1 })],
    ['a page', async () => new Response('<html>')],
    ['nothing', async () => { throw new Error('down'); }],
  ])('uses the copy on %s', async (_, fetch) => expect(await loadRules(fetch, copy)).toBe(copy));

  test('prefers the last list it read over the copy', async () => {
    let time = 0;
    const now = () => time;
    await loadRules(answer(rules), copy, { now });
    time = 300_000;
    expect(await loadRules(answer({}, 500), copy, { now })).toEqual(rules);
  });
});

describe('the list itself', () => {
  const names = [...live.trusted.domains, ...live.blocked.domains];
  test('can be used', () => expect(isRules(live)).toBe(true));
  test('has plain host names, each once', () => {
    for (const n of names) expect(n).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    expect(new Set(names).size).toBe(names.length);
  });
  test('trusts no place where anybody can publish', () => {
    for (const n of ['github.com', 'github.io', 'youtube.com', 'medium.com', 'reddit.com', 'x.com', 'archive.org', 'stackoverflow.com', 'npmjs.com', 'com', 'org', 'io']) expect(live.trusted.domains).not.toContain(n);
    for (const u of ['https://a.app.flisk.si/', 'https://pages.flisk.si/x', 'https://someone.flisk.sh/']) expect(judge(u, live)).toBe('unknown');
  });
});
