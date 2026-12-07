// The Slack connect flow is gated by SLACK_ENABLED (ADR 0105 step 1): with the flag unset or not 'true', start answers 503
// and never redirects to slack.com, and the callback refuses before any token exchange. With the flag 'true' start redirects.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { ENV, URL_BASE, harness, token } from './support.js';

const ON = { ...ENV, SLACK_ENABLED: 'true' };
const OFF = { ...ENV };
const delete_ = (env) => {
  const copy = { ...env };
  delete copy.SLACK_ENABLED;
  return copy;
};

function slackHarness() {
  const calls = [];
  const h = harness({
    catalog: createCatalog(CATALOG),
    fetch: async (url) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ ok: true, access_token: 'xoxp-test' }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { h, calls };
}

const startFor = async (h, env) => {
  const form = new URLSearchParams({ t: await token({ scopes: ['manage'] }), return: 'https://chat.flisk.si/settings' });
  return h.send(new Request(`${URL_BASE}/connect/slack/start`, { method: 'POST', headers: { origin: 'https://chat.flisk.si' }, body: form }), env);
};

describe('slack connect start is gated by SLACK_ENABLED', () => {
  test('with SLACK_ENABLED unset, start is refused 503 and does not redirect to slack.com', async () => {
    const { h } = slackHarness();
    const res = await startFor(h, delete_(OFF));
    expect(res.status).toBe(503);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('with SLACK_ENABLED set to anything but "true", start is refused 503', async () => {
    for (const v of ['false', '1', 'TRUE', '']) {
      const { h } = slackHarness();
      const res = await startFor(h, { ...OFF, SLACK_ENABLED: v });
      expect(res.status).toBe(503);
      expect(res.headers.get('location')).toBeNull();
    }
  });

  test('with SLACK_ENABLED "true", start redirects to Slack authorize', async () => {
    const { h } = slackHarness();
    const res = await startFor(h, ON);
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')).origin).toBe('https://slack.com');
  });

  test('with SLACK_ENABLED unset, the callback refuses before any token exchange', async () => {
    const { h, calls } = slackHarness();
    const res = await h.get('/oauth/slack/callback?code=the-code&state=anything', { env: delete_(OFF) });
    expect(res.status).toBe(503);
    expect(calls.filter((u) => u.startsWith('https://slack.com/api/oauth.v2.access')).length).toBe(0);
  });
});
