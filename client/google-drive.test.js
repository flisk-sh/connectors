import { describe, expect, it } from 'bun:test';
import { parseGdriveCommand } from './google-drive.js';

describe('parseGdriveCommand', () => {
  it('parses open my drive (the catalog voice phrase)', () => {
    expect(parseGdriveCommand('open my drive')).toEqual({ cmd: 'open-drive' });
    expect(parseGdriveCommand('Please open my Drive.')).toEqual({ cmd: 'open-drive' });
  });

  it('parses searches and keeps the query as typed', () => {
    expect(parseGdriveCommand('search drive for Q4 Goals')).toEqual({ cmd: 'search-drive', query: 'Q4 Goals' });
    expect(parseGdriveCommand('look up google drive budget v1.2.0!')).toEqual({ cmd: 'search-drive', query: 'budget v1.2.0!' });
    expect(parseGdriveCommand('find drive api guide')).toEqual({ cmd: 'search-drive', query: 'api guide' });
  });

  it('parses file opens and keeps the file name as typed', () => {
    expect(parseGdriveCommand('open drive file Roadmap 2026.pdf')).toEqual({ cmd: 'open-file', target: 'Roadmap 2026.pdf' });
    expect(parseGdriveCommand('please can you read google drive file Notes')).toEqual({ cmd: 'open-file', target: 'Notes' });
  });

  it('returns null when the query or file name is missing', () => {
    expect(parseGdriveCommand('search drive for')).toBeNull();
    expect(parseGdriveCommand('search drive')).toBeNull();
    expect(parseGdriveCommand('open drive file')).toBeNull();
    expect(parseGdriveCommand('open drive')).toBeNull();
  });

  it('ignores questions, code requests, long text and empty input', () => {
    expect(parseGdriveCommand('how do I search drive for a file')).toBeNull();
    expect(parseGdriveCommand('write a script to search drive')).toBeNull();
    expect(parseGdriveCommand(`search drive for ${'a'.repeat(120)}`)).toBeNull();
    expect(parseGdriveCommand('')).toBeNull();
    expect(parseGdriveCommand(null)).toBeNull();
  });

  it('stays fast on long hostile input', () => {
    const start = performance.now();
    parseGdriveCommand(`please ${'can you '.repeat(14)}search`);
    expect(performance.now() - start).toBeLessThan(50);
  });
});
