// ADR 0102 tells the operator which URL to paste into the GitHub App settings. It must be the route the Worker serves.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const adr = readFileSync(new URL('../../docs/adr/0102-migrate-github.md', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

describe('ADR 0102 GitHub App webhook URL', () => {
  test('gives the route the Worker serves, not the old /webhooks/github path', () => {
    expect(adr).toContain('connectors.flisk.si/webhooks/github-app');
    expect(adr).not.toMatch(/connectors\.flisk\.si\/webhooks\/github(?!-app)/);
  });

  test('matches the route table in worker/README.md', () => {
    expect(readme).toContain('`POST /webhooks/github-app`');
  });
});
