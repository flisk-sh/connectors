// The worker README route table is the caller's contract for GET /api/connections. It must list every status the
// endpoint can answer, including not_wired (a platform connector with no adapter, see src/connections.js statusOf).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const README = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8');
const row = README.split('\n').find((line) => line.startsWith('| `GET /api/connections` |')) || '';

describe('worker/README.md GET /api/connections row', () => {
  test('the row exists', () => {
    expect(row).not.toBe('');
  });

  test('the row lists not_wired among the statuses', () => {
    expect(row).toContain('`not_wired`');
  });

  test('the README says not_wired means every action answers 501', () => {
    expect(README).toMatch(/`not_wired`[^\n]*501/);
  });
});
