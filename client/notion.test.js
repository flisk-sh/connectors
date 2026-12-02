// The Notion phrase parser, ported from chat's test/plugin-notion.test.js (ADR 0104).
import { describe, expect, it } from 'bun:test';
import { parseNotionCommand } from './notion.js';

describe('parseNotionCommand', () => {
  it('parses save to notion (the catalog voice phrase), with or without a title', () => {
    expect(parseNotionCommand('save to notion')).toEqual({ cmd: 'save-to-notion', title: '' });
    expect(parseNotionCommand('Please save to Notion.')).toEqual({ cmd: 'save-to-notion', title: '' });
    expect(parseNotionCommand('save Q4 Goals to notion')).toEqual({ cmd: 'save-to-notion', title: 'Q4 Goals' });
    expect(parseNotionCommand('save notes to notion to notion')).toEqual({ cmd: 'save-to-notion', title: 'notes to notion' });
  });

  it('parses searches and keeps the query as typed', () => {
    expect(parseNotionCommand('search notion for node.js')).toEqual({ cmd: 'search-notion', query: 'node.js' });
    expect(parseNotionCommand('find notion API guide')).toEqual({ cmd: 'search-notion', query: 'API guide' });
    expect(parseNotionCommand('please can you open notion Roadmap v1.2.0!')).toEqual({ cmd: 'search-notion', query: 'Roadmap v1.2.0!' });
  });

  it('parses page creation and keeps the title as typed', () => {
    expect(parseNotionCommand('create a notion page titled v1.2.0 release')).toEqual({ cmd: 'create-page', title: 'v1.2.0 release' });
    expect(parseNotionCommand('add notion page for Build checklist')).toEqual({ cmd: 'create-page', title: 'Build checklist' });
  });

  it('returns null when the query or title is missing', () => {
    expect(parseNotionCommand('search notion for')).toBeNull();
    expect(parseNotionCommand('search notion')).toBeNull();
    expect(parseNotionCommand('create a notion page titled')).toBeNull();
    expect(parseNotionCommand('create a notion page')).toBeNull();
    expect(parseNotionCommand('save')).toBeNull();
  });

  it('ignores questions, code requests, look-alikes and long text', () => {
    expect(parseNotionCommand('how do I save to notion')).toBeNull();
    expect(parseNotionCommand('write a script to save to notion')).toBeNull();
    expect(parseNotionCommand('save this to notional')).toBeNull();
    expect(parseNotionCommand(`save ${'a'.repeat(200)} to notion`)).toBeNull();
    expect(parseNotionCommand('')).toBeNull();
  });

  it('accepts inputs up to 200 characters, as the README rule and the gateway title limit allow', () => {
    expect(parseNotionCommand(`create a notion page titled ${'x'.repeat(150)}`)).toEqual({ cmd: 'create-page', title: 'x'.repeat(150) });
    expect(parseNotionCommand(`save ${'a'.repeat(115)} to notion`)).toEqual({ cmd: 'save-to-notion', title: 'a'.repeat(115) });
    expect(parseNotionCommand(`create a notion page titled ${'x'.repeat(200 - 'create a notion page titled '.length)}`)).not.toBeNull();
    expect(parseNotionCommand(`create a notion page titled ${'x'.repeat(201 - 'create a notion page titled '.length)}`)).toBeNull();
  });

  it('stays fast on long hostile input', () => {
    const start = performance.now();
    parseNotionCommand(`please ${'can you '.repeat(14)}save`);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
