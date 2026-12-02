// The worker README is the caller's contract. Its GET /api/connections row must name every status the route can answer
// (see statusOf in src/connections.js), including not_wired for a platform connector with no adapter.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const README = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8');
const row = README.split('\n').find((line) => line.startsWith('| `GET /api/connections` |')) || '';

describe('worker/README.md GET /api/connections status list', () => {
  test('the row exists', () => {
    expect(row).not.toBe('');
  });

  test('every status statusOf can return is documented', () => {
    for (const status of ['connected', 'needs_reconnect', 'not_connected', 'available', 'not_wired', 'not_available']) {
      expect(row).toContain(`\`${status}\``);
    }
  });

  test('the row says a platform connector with no adapter shows not_wired', () => {
    expect(row).toContain('not_wired');
    expect(row).toMatch(/platform connector with no adapter/);
  });
});
