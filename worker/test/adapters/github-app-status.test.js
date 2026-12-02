// A platform connector whose platformEnv names are not set has no key to call with, so /api/connections must not
// say it is available. The github-app adapter answers 'the GitHub App is not configured' until GITHUB_APP_ID and
// GITHUB_APP_KEY are set (the App is not registered yet), so its status is not_available until both are present.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { listConnections } from '../../src/connections.js';
import { createCatalog } from '../../src/catalog.js';
import { createFakeD1 } from '../fake-d1.js';

const GITHUB_APP = JSON.parse(readFileSync(new URL('../../../connectors/github-app.json', import.meta.url), 'utf8'));

async function statusFor(env) {
  const rows = await listConnections(createFakeD1(), 'alice', createCatalog({ 'github-app': GITHUB_APP }), { env });
  return rows.find((r) => r.name === 'github-app').status;
}

describe('github-app status when the App is not configured', () => {
  test('with GITHUB_APP_ID and GITHUB_APP_KEY unset it is not_available, not available', async () => {
    expect(await statusFor({})).toBe('not_available');
  });

  test('with no env at all it is not_available', async () => {
    const rows = await listConnections(createFakeD1(), 'alice', createCatalog({ 'github-app': GITHUB_APP }));
    expect(rows.find((r) => r.name === 'github-app').status).toBe('not_available');
  });

  test('with only one of the two names set it is still not_available', async () => {
    expect(await statusFor({ GITHUB_APP_ID: '12345' })).toBe('not_available');
    expect(await statusFor({ GITHUB_APP_KEY: 'key' })).toBe('not_available');
  });

  test('an empty value does not count as configured', async () => {
    expect(await statusFor({ GITHUB_APP_ID: '', GITHUB_APP_KEY: 'key' })).toBe('not_available');
  });

  test('with both names set it is available (the platform adapter is wired)', async () => {
    expect(await statusFor({ GITHUB_APP_ID: '12345', GITHUB_APP_KEY: 'key' })).toBe('available');
  });
});
