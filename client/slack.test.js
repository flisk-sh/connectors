// Slack phrase parser tests, ported from chat's test/plugin-slack.test.js. The voice phrases come from connectors/slack.json.
import { describe, expect, it } from 'bun:test';
import { parseSlackCommand } from './slack.js';
import catalog from '../connectors/slack.json';

const post = (message, channel = 'general') => ({ cmd: 'post-message', channel, message });

describe('parseSlackCommand', () => {
  it('parses every voice phrase the connector lists for slack', () => {
    for (const v of catalog.voice) expect(parseSlackCommand(v)?.cmd).toBe('post-message');
  });

  it('parses post commands, with and without a channel', () => {
    expect(parseSlackCommand('post to slack')).toEqual(post(''));
    expect(parseSlackCommand('post to slack #engineering')).toEqual(post('', 'engineering'));
    expect(parseSlackCommand('post deploy done to slack #general')).toEqual(post('deploy done'));
    expect(parseSlackCommand('send deploy done to slack')).toEqual(post('deploy done'));
    expect(parseSlackCommand('Please post hi to Slack #Ops')).toEqual(post('hi', 'ops'));
  });

  it('keeps the casing and punctuation of the message', () => {
    expect(parseSlackCommand('post Deploy v1.2.0! to slack #releases')).toEqual(post('Deploy v1.2.0!', 'releases'));
    expect(parseSlackCommand('post see https://x.io/a?b=1 to slack')).toEqual(post('see https://x.io/a?b=1'));
    expect(parseSlackCommand('post moving to slack next week to slack #team')).toEqual(post('moving to slack next week', 'team'));
  });

  it('does not block messages that mention code words', () => {
    expect(parseSlackCommand('post API deploy done to slack #ops')).toEqual(post('API deploy done', 'ops'));
    expect(parseSlackCommand('post the website is down to slack #ops')).toEqual(post('the website is down', 'ops'));
    expect(parseSlackCommand('search slack for build logs')).toEqual({ cmd: 'search-slack', query: 'build logs' });
    expect(parseSlackCommand('check slack for the library release')).toEqual({ cmd: 'search-slack', query: 'the library release' });
  });

  it('parses search commands and keeps the query as typed', () => {
    expect(parseSlackCommand('search slack for Release Notes v2')).toEqual({ cmd: 'search-slack', query: 'Release Notes v2' });
    expect(parseSlackCommand('search slack forecast')).toEqual({ cmd: 'search-slack', query: 'forecast' });
    expect(parseSlackCommand('search slack for')).toBeNull();
    expect(parseSlackCommand('search slack')).toBeNull();
  });

  it('ignores questions, code requests and look-alikes', () => {
    expect(parseSlackCommand('how do I post to slack')).toBeNull();
    expect(parseSlackCommand('write a script for slack webhook')).toBeNull();
    expect(parseSlackCommand('post hi to slackers')).toBeNull();
    expect(parseSlackCommand('post hi to slack two words')).toBeNull();
    expect(parseSlackCommand('postman to slack')).toBeNull();
    expect(parseSlackCommand('')).toBeNull();
    expect(parseSlackCommand(null)).toBeNull();
    expect(parseSlackCommand(`post ${'a'.repeat(190)} to slack`)).toBeNull();
    expect(parseSlackCommand(`post ${'a'.repeat(201)} to slack`)).toBeNull();
  });

  it('parses posts up to the 200-char input limit, not just 120', () => {
    const message = 'a'.repeat(150);
    expect(`post ${message} to slack #ops`.length).toBe(169);
    expect(parseSlackCommand(`post ${message} to slack #ops`)).toEqual(post(message, 'ops'));
    const max = 'b'.repeat(200 - 'post  to slack'.length);
    expect(parseSlackCommand(`post ${max} to slack`)?.message).toBe(max);
  });

  it('stays fast on long hostile input', () => {
    const start = performance.now();
    parseSlackCommand(`post ${' to slac'.repeat(14)}`);
    parseSlackCommand(`search slack ${'for '.repeat(25)}`);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
