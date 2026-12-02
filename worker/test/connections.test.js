import { describe, expect, test } from 'bun:test';
import { listConnections, statusOf } from '../src/connections.js';
import { createCatalog } from '../src/catalog.js';
import { createFakeD1 } from './fake-d1.js';

describe('statusOf', () => {
  test('a platform connector with no adapter is not_wired, not available', () => {
    expect(statusOf('platform', undefined, false)).toBe('not_wired');
  });
  test('a platform connector with an adapter stays available', () => {
    expect(statusOf('platform', undefined, true)).toBe('available');
    expect(statusOf('platform', undefined)).toBe('available');
  });
  test('none stays available', () => {
    expect(statusOf('none', undefined)).toBe('available');
  });
});

describe('GET /api/connections list for google-maps', () => {
  test('google-maps (platform, no adapter) is not_wired and keeps its action count', async () => {
    const catalog = createCatalog({
      'google-maps': {
        service: 'google-maps',
        kind: 'platform',
        auth: 'google-api-key',
        capabilities: [{ id: 'places_search' }, { id: 'place_get' }],
      },
    });
    const rows = await listConnections(createFakeD1(), 'alice', catalog);
    const gm = rows.find((r) => r.name === 'google-maps');
    expect(gm.status).toBe('not_wired');
    expect(gm.kind).toBe('platform');
    expect(gm.actions).toBe(2);
  });
});

describe('GET /api/connections actions count for github', () => {
  test('a returnsSecret capability is not counted, the same as describe', async () => {
    const catalog = createCatalog({
      github: {
        service: 'github',
        kind: 'oauth',
        auth: 'github-oauth',
        capabilities: [
          { id: 'my_pull_requests', access: 'read' },
          { id: 'get_pull_request', access: 'read' },
          { id: 'get_issue', access: 'read' },
          { id: 'find_item_repo', access: 'read' },
          { id: 'git_credential', access: 'read', returnsSecret: true },
        ],
      },
    });
    const rows = await listConnections(createFakeD1(), 'alice', catalog);
    const gh = rows.find((r) => r.name === 'github');
    expect(gh.actions).toBe(4);
  });
});
