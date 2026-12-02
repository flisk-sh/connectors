// Inbound webhooks from providers. Only the GitHub App receiver so far (ADR 0102): POST /webhooks/github-app.
// Off unless env GITHUB_APP_ENABLED is exactly "1" (404 otherwise, before anything is read). The signature is checked
// against GITHUB_APP_WEBHOOK_SECRET, in constant time, before the body is used. Only then is the event handed to the
// github-app adapter (action handle_webhook). The adapter gets platformEnv only: the webhook secret never reaches it.
import { adapterOf, platformEnvOf } from './gateway.js';
import { verifySignature } from './adapters/github-app.js';
import { json, readCappedText } from './http.js';

// GitHub sends webhook payloads up to about 25 MB. The cap sits above that, so a real delivery is never refused, while an
// unsigned or hostile body is never buffered whole. Read with a content-length check and a bounded stream (see http.js).
export const GITHUB_WEBHOOK_MAX_BYTES = 26 * 1024 * 1024;

export async function githubAppWebhook(req, ctx) {
  const { env, deps } = ctx;
  if (!env || env.GITHUB_APP_ENABLED !== '1') return json(404, { error: 'not_found' });
  if (req.method !== 'POST') return json(405, { error: 'method' });

  let body;
  try {
    body = await readCappedText(req, GITHUB_WEBHOOK_MAX_BYTES);
  } catch {
    return json(400, { error: 'bad_input' });
  }
  if (body === null) return json(413, { error: 'too_large' });
  if (!(await verifySignature(env.GITHUB_APP_WEBHOOK_SECRET, body, req.headers.get('x-hub-signature-256')))) {
    return json(401, { error: 'bad_signature' });
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return json(400, { error: 'json' });
  }

  const desc = deps.catalog.get('github-app');
  const adapter = adapterOf('github-app');
  if (!desc || !adapter) return json(501, { error: 'not_wired' });
  try {
    const out = await adapter.call({
      action: 'handle_webhook',
      capability: null,
      args: { event: req.headers.get('x-github-event') || '', payload },
      env: platformEnvOf(desc, env),
      fetch: deps.fetch,
      // The D1 binding for the auto_repos store (ADR 0102). Only this call gets it, never platformEnv.
      db: env.DB,
      token: null,
      login: null,
      connector: desc,
    });
    return json(202, out);
  } catch (err) {
    if (err && err.status === 400) return json(400, { error: 'bad_input' });
    console.log('github-app webhook failed', String(err?.message || err).slice(0, 200));
    return json(502, { error: 'upstream' });
  }
}
