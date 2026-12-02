// ADR 0107, worker/README.md and connectors/maps.json describe the maps connector. They must match worker/src/gateway.js
// (RATE_DEFAULTS, rateLimitFor) and worker/src/adapters/maps.js (baseOf, transportOf).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const adr = readFileSync(new URL('../../docs/adr/0107-migrate-maps.md', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const maps = JSON.parse(readFileSync(new URL('../../connectors/maps.json', import.meta.url), 'utf8'));

describe('worker/README.md documents the maps rate limit', () => {
  test('the per-IP and per-app variables are in the env table with their defaults (30 and 120 per minute)', () => {
    expect(readme).toMatch(/\| `MAPS_RATE_PER_IP_PER_MIN` \|[^\n]*\b30\b/);
    expect(readme).toMatch(/\| `MAPS_RATE_PER_APP_PER_MIN` \|[^\n]*\b120\b/);
  });

  test('does not say the variables are missing from this repo', () => {
    expect(readme).not.toContain('not in this repo yet');
    expect(readme).not.toContain('land with PR #44');
  });
});

describe('ADR 0107 status matches the code', () => {
  test('the gateway rate limit is done, not listed as still open', () => {
    expect(adr).not.toMatch(/Still open:[^\n]*gateway rate limit/);
    expect(adr).toMatch(/rate limit[^\n]*\b(done|implemented)\b/i);
  });

  test('anonymous guest reads exist, so the ADR does not say they are missing', () => {
    expect(adr).not.toContain('which do not exist yet');
  });

  test('the MAPS binding startup check is reported as not done', () => {
    expect(adr).toContain('Startup check: not done');
    expect(adr).not.toContain('Add a startup check');
  });
});

describe('connectors/maps.json note matches the adapter base URL', () => {
  test('MAPS_URL sets the base URL even when the MAPS binding is present', () => {
    expect(maps.note).not.toContain('used when there is no binding');
    expect(maps.note).toMatch(/MAPS_URL[^.]*base URL[^.]*binding/);
  });
});
