import { describe, expect, it } from 'bun:test';
import { parseGithubCommand } from './github.js';

describe('parseGithubCommand', () => {
  it('parses open my pull requests (the catalog voice phrase)', () => {
    expect(parseGithubCommand('open my pull requests')).toEqual({ cmd: 'my-prs' });
    expect(parseGithubCommand('Please show my pull requests.')).toEqual({ cmd: 'my-prs' });
  });

  it('parses PR lookups', () => {
    expect(parseGithubCommand('open pr 12')).toEqual({ cmd: 'get-pr', number: 12 });
    expect(parseGithubCommand('Check GitHub PR #565')).toEqual({ cmd: 'get-pr', number: 565 });
    expect(parseGithubCommand('review pull request 7!')).toEqual({ cmd: 'get-pr', number: 7 });
  });

  it('parses issue lookups', () => {
    expect(parseGithubCommand('show issue 498')).toEqual({ cmd: 'get-issue', number: 498 });
    expect(parseGithubCommand('please can you open github issue #35')).toEqual({ cmd: 'get-issue', number: 35 });
    expect(parseGithubCommand('review issue 5')).toBeNull();
  });

  it('parses a repo target: owner/repo#12, "12 in owner/repo", or a bare owner/repo#12', () => {
    expect(parseGithubCommand('open pr flisk-sh/chat#565')).toEqual({ cmd: 'get-pr', number: 565, repo: 'flisk-sh/chat' });
    expect(parseGithubCommand('show pr 565 in flisk-sh/chat')).toEqual({ cmd: 'get-pr', number: 565, repo: 'flisk-sh/chat' });
    expect(parseGithubCommand('show issue #7 of a/b.c')).toEqual({ cmd: 'get-issue', number: 7, repo: 'a/b.c' });
    expect(parseGithubCommand('open flisk-sh/chat#12')).toEqual({ cmd: 'get-item', number: 12, repo: 'flisk-sh/chat' });
    expect(parseGithubCommand('open 12')).toBeNull();
    expect(parseGithubCommand('review a/b#1')).toBeNull();
    expect(parseGithubCommand('open pr 12 in nowhere')).toBeNull();
  });

  it('returns null when the number is missing or there is more text', () => {
    expect(parseGithubCommand('open pr')).toBeNull();
    expect(parseGithubCommand('open pr abc')).toBeNull();
    expect(parseGithubCommand('open pr 12 and 13')).toBeNull();
    expect(parseGithubCommand('open pr 123456789')).toBeNull();
  });

  it('ignores questions, code requests and long text', () => {
    expect(parseGithubCommand('how do I open a pr')).toBeNull();
    expect(parseGithubCommand('write an api that lists pull requests')).toBeNull();
    expect(parseGithubCommand(`open pr ${'1'.repeat(120)}`)).toBeNull();
    expect(parseGithubCommand('')).toBeNull();
  });

  it('stays fast on long hostile input', () => {
    const start = performance.now();
    parseGithubCommand(`please ${'can you '.repeat(14)}open`);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
