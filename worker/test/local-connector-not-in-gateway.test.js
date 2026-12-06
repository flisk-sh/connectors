// ADR 0121: a local connector is run by the app on the person's side. The gateway must never list it or call it.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { CATALOG } from '../src/catalog.generated.js';
import { ADAPTERS } from '../src/adapters.generated.js';

const local = JSON.parse(readFileSync(new URL('../../connectors/claude-local.json', import.meta.url), 'utf8'));

test('claude-local is a local connector with a login definition, and the gateway does not know it', () => {
  expect(local.kind).toBe('local');
  expect(local.login.models.map((m) => m.id)).toEqual(['sonnet', 'opus', 'haiku']);
  expect(CATALOG['claude-local']).toBeUndefined();
  expect(ADAPTERS['claude-local']).toBeUndefined();
});

test('no connector in the gateway catalog is local', () => {
  expect(Object.values(CATALOG).filter((c) => c.kind === 'local')).toEqual([]);
});
