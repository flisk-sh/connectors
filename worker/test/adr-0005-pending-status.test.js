// ADR 0005 is the contract for pending.status. Every status approvePending() writes must be named in the ADR,
// so a reader of the decision knows every state a pending row can end in.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ADR = readFileSync(join(import.meta.dir, '..', '..', 'docs', 'adr', '0005-write-and-spend-need-approval.md'), 'utf8');
const GATEWAY = readFileSync(join(import.meta.dir, '..', 'src', 'gateway.js'), 'utf8');
const statusLine = ADR.split('\n').find((line) => line.includes('`pending.status`')) || '';

describe('ADR 0005 pending.status', () => {
  test('the status line exists', () => {
    expect(statusLine).not.toBe('');
  });

  test('every status gateway.js writes to pending is named in the ADR', () => {
    const written = new Set([...GATEWAY.matchAll(/UPDATE pending SET status = '(\w+)'/g)].map((m) => m[1]));
    written.add('waiting'); // the row is created as waiting (INSERT in the create path)
    expect(written.size).toBeGreaterThan(1);
    for (const status of written) {
      expect(statusLine).toContain(`\`${status}\``);
    }
  });

  test('the ADR lists waiting, running, done, failed and expired', () => {
    for (const status of ['waiting', 'running', 'done', 'failed', 'expired']) {
      expect(statusLine).toContain(`\`${status}\``);
    }
  });
});
