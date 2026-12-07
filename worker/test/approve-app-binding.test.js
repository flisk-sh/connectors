// A pending row belongs to the app that created it: another app's approve token (same login, scope approve) gets 404 and the row stays waiting.
import { describe, expect, test } from 'bun:test';
import { ENV, NAME, NOW, SECRETS, createUpstream, harness, token } from './support.js';
import { saveGrant } from '../src/vault.js';
import { APP_POLICY } from '../src/app-policy.js';

// Only chat may approve in the real list; the row binding is checked with a second app that may.
const appPolicy = { ...APP_POLICY, account: { ...APP_POLICY.account, scopes: ['approve'] } };

const GRANT = { access: 'access-old', refresh: 'refresh-old', expires: NOW + 3600 };

describe('approve is bound to the app that parked the row', () => {
  test("a different app's approve token gets 404 and the row stays waiting; the creating app still approves it", async () => {
    const up = createUpstream();
    const h = harness({ fetch: up.fetch, appPolicy });
    await saveGrant(h.db, ENV, 'alice', NAME, GRANT, NOW);
    const created = await h.post(
      '/api/call',
      { connector: NAME, action: 'items_remove', args: { id: 7, reason: 'dup' } },
      { auth: `App ${await token({ app: 'chat', scopes: ['write'] })}` },
    );
    expect(created.status).toBe(202);
    const { pending } = await created.json();

    const foreign = await h.post(
      `/api/pending/${pending.id}/approve`,
      {},
      { auth: `App ${await token({ app: 'account', scopes: ['approve'] }, SECRETS.account)}` },
    );
    expect(foreign.status).toBe(404);
    expect((await h.db.prepare('SELECT status FROM pending WHERE id = ?').bind(pending.id).first()).status).toBe('waiting');
    expect(up.state.toolCalls.filter((t) => t.name === 'remove_item').length).toBe(0);

    const own = await h.post(
      `/api/pending/${pending.id}/approve`,
      {},
      { auth: `App ${await token({ app: 'chat', scopes: ['approve'] })}` },
    );
    expect(own.status).toBe(200);
    expect(up.state.toolCalls.filter((t) => t.name === 'remove_item').length).toBe(1);
  });
});
