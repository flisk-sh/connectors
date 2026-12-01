// The GitHub App that runs the review bot (kind platform, ADR 0102). Ported from chat's src/github-app.js: the webhook
// signature check, the App JWT, and the installation token. The two write actions the bot needs are here: post a pull
// request review and post a comment. The webhook route, the review model call and the Fleet run are not in this file.
// Write actions reach this adapter only after a person approves the pending call (the gateway's write rule).
// The App id and private key come only from platformEnv (GITHUB_APP_ID, GITHUB_APP_KEY). Nothing is returned that is a secret.

const API = 'https://api.github.com';
const enc = new TextEncoder();
const EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'];
const BODY_MAX = 65536;

const b64url = (u) => btoa(String.fromCharCode(...new Uint8Array(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hexOf = (u) => [...new Uint8Array(u)].map((b) => b.toString(16).padStart(2, '0')).join('');
const badInput = (message) => Object.assign(new Error(message), { status: 400 });

// The webhook check: GitHub signs the raw body with the webhook secret ("sha256=<hex>"). Constant time compare.
export async function verifySignature(secret, body, header) {
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(header || '')) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hexOf(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  const got = header.slice(7);
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ (got.charCodeAt(i) || 0);
  return diff === 0;
}

// The App's private key must be PKCS#8 PEM (openssl pkcs8 -topk8 -nocrypt -in app.pem); GitHub hands out PKCS#1.
async function appJwt(env, now = Date.now()) {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_KEY) throw new Error('the GitHub App is not configured');
  const der = Uint8Array.from(atob(String(env.GITHUB_APP_KEY).replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(now / 1000) - 30;
  const head = b64url(enc.encode('{"alg":"RS256","typ":"JWT"}'));
  const body = b64url(enc.encode(JSON.stringify({ iat, exp: iat + 540, iss: env.GITHUB_APP_ID })));
  return `${head}.${body}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${body}`)))}`;
}

// The installation token for one installation. Never returned to a caller: the adapter uses it for one request.
export async function installationToken(env, installation, fetchImpl, now = Date.now()) {
  const res = await fetchImpl(`${API}/app/installations/${installation}/access_tokens`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await appJwt(env, now)}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flisk-connectors',
    },
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the App installation`);
  const token = (await res.json().catch(() => null))?.token;
  if (typeof token !== 'string' || !token) throw new Error('GitHub gave no installation token');
  return token;
}

async function ghPost(fetchImpl, token, path, body) {
  const res = await fetchImpl(`${API}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'flisk-connectors',
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split('/').slice(-2).join('/')}`);
  return res.json().catch(() => ({}));
}

const validRepo = (r) => typeof r === 'string' && /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(r) && r.split('/').every((x) => !/^\.+$/.test(x));
const numberField = (v, what) => {
  const n = typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v) : v;
  if (!Number.isInteger(n) || n < 1) throw badInput(`${what} must be a whole number, 1 or more`);
  return n;
};

// Checks the shared fields of both write actions and returns them.
function target(input) {
  if (!validRepo(input.repo)) throw badInput('repo must be owner/repo');
  const number = numberField(input.number, 'number');
  const installation = numberField(input.installation, 'installation');
  if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > BODY_MAX) throw badInput(`body must be 1 to ${BODY_MAX} characters`);
  return { repo: input.repo, number, installation, body: input.body };
}

// The gateway calls this for an approved write. token is null for kind platform, and env holds only platformEnv names.
export async function call({ action, args, env, fetch: fetchImpl }) {
  const input = args && typeof args === 'object' ? args : {};
  if (action === 'post_pr_review') {
    const t = target(input);
    if (!EVENTS.includes(input.event)) throw badInput(`event must be one of ${EVENTS.join(', ')}`);
    const token = await installationToken(env, t.installation, fetchImpl);
    const d = await ghPost(fetchImpl, token, `/repos/${t.repo}/pulls/${t.number}/reviews`, { event: input.event, body: t.body });
    return { id: d.id ?? null, url: typeof d.html_url === 'string' ? d.html_url : null, event: input.event };
  }
  if (action === 'post_pr_comment') {
    const t = target(input);
    const token = await installationToken(env, t.installation, fetchImpl);
    const d = await ghPost(fetchImpl, token, `/repos/${t.repo}/issues/${t.number}/comments`, { body: t.body });
    return { id: d.id ?? null, url: typeof d.html_url === 'string' ? d.html_url : null };
  }
  throw badInput(`unknown github-app action: ${action}`);
}
