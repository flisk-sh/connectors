// Flisk Ship (ADR 0130): puts a person's public GitHub repository online. Each call is signed for that person and one action
// (a JWT, ADR 0129); ship checks that the project is theirs. Redirects are refused.
import { newestKey, signServiceJwt } from '../service-jwt.js';
import { UNSAFE_SUMMARY_CHARS } from '../unsafe-chars.js';

const BASE = 'https://ship.flisk.si';
const TIMEOUT_MS = 20_000;
const LOG_CHARS = 8000;

// ship's own name of each call -> method and path. The names are the actions in ship's caller list (its ADR 0028).
export const ROUTES = {
  project_list: ['GET', '/api/projects'],
  project_create: ['POST', '/api/projects'],
  project_deploy: ['POST', '/api/projects/{id}/deploy'],
  deployment_read: ['GET', '/api/deployments/{id}'],
};

const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[A-Za-z0-9-]{1,64}$/;
// The same rule as ship's parseRepo, so nobody is asked to approve a repository ship would refuse.
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

function repoOf(args) {
  const repo = typeof args?.repo === 'string' ? args.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '') : '';
  if (!REPO.test(repo) || repo.endsWith('.git')) throw fail(400, 'repo must be a GitHub repository like octo/shop');
  return repo;
}

export function approvalSummary(action, args) {
  if (action !== 'deploy') return null;
  return `Put ${repoOf(args)} online at a public address. While it is live, later pushes to it go online without asking again`;
}

// What is stored, approved and run: the repository only, written as owner/name.
export const normalizeArgs = (action, args) => (action === 'deploy' ? { repo: repoOf(args) } : args);

async function ask(ctx, action, { id, body } = {}) {
  const [method, path] = ROUTES[action];
  const token = await signServiceJwt(
    { iss: 'connectors', kid: ctx.key.kid, aud: BASE, login: ctx.login, githubId: ctx.githubId, action, why: 'approved' },
    ctx.key.privateKey,
    Date.now() / 1000,
  );
  let res;
  try {
    res = await ctx.fetch(BASE + path.replace('{id}', id), {
      method,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'flisk-connectors', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
      redirect: 'manual',
    });
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw fail(504, 'ship did not answer in time');
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (res.status === 409) throw fail(403, data?.needs === 'provider' ? 'on ship.flisk.si, connect a free provider, or the one this project is set to: the app runs there' : 'a deploy of this project is still running');
  if (res.status === 404) throw fail(404, 'that is not one of your deployments or projects');
  if (res.status === 400) throw fail(400, action === 'project_deploy' ? 'ship cannot deploy this project, open it on ship.flisk.si' : 'ship refused this repository');
  if (res.status < 200 || res.status > 299) throw fail(502, `ship answered ${res.status}`);
  if (!data) throw fail(502, 'ship gave no readable answer');
  return data;
}

// The log is written by the deployed app: line breaks stay, other control and hidden characters become spaces.
const cleanLog = (log) =>
  Array.from(String(log || '')).slice(-LOG_CHARS).join('').split('\n').map((line) => line.replace(UNSAFE_SUMMARY_CHARS, ' ')).join('\n');

export async function call({ action, args, env, fetch, login, githubId }) {
  const key = newestKey(env);
  if (!key) throw fail(503, 'ship is not configured');
  const ctx = { key, fetch, login, githubId };

  if (action === 'projects') {
    const { projects } = await ask(ctx, 'project_list');
    if (!Array.isArray(projects)) throw fail(502, 'ship gave no readable answer');
    return projects.map((p) => ({ id: p.id, repo: p.repo, status: p.status, url: p.shortDomain || p.domain || p.url || null, deployment: p.deployId }));
  }
  if (action === 'deployment') {
    if (typeof args?.id !== 'string' || !ID.test(args.id)) throw fail(400, 'id must be a deployment id from deploy or projects');
    const d = await ask(ctx, 'deployment_read', { id: args.id });
    return { id: d.id, project: d.projectId, status: d.status, url: d.status === 'live' ? d.shortDomain || d.domain || d.url : null, reason: d.reason && cleanLog(d.reason), startedAt: d.startedAt, log: cleanLog(d.log) };
  }
  if (action === 'deploy') {
    const repo = repoOf(args);
    const project = await ask(ctx, 'project_create', { body: { repo } });
    if (!ID.test(project.id)) throw fail(502, 'ship gave no readable answer');
    const started = await ask(ctx, 'project_deploy', { id: project.id });
    return { deployment: started.id, project: project.id, repo };
  }
  throw fail(501, 'not wired yet');
}
