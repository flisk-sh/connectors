// Flisk Ship (ADR 0130): puts a person's GitHub repository online. Each call is signed for that person and one action
// (a JWT, ADR 0129); ship checks that the project is theirs. Redirects are refused.
import { newestKey, signServiceJwt } from '../service-jwt.js';
import { HIDDEN_CHARS } from '../unsafe-chars.js';

const BASE = 'https://ship.flisk.si';
const TIMEOUT_MS = 20_000;
const LOG_CHARS = 8000;

// ship's own name of each call -> method and path. The names are the actions in ship's caller list (its ADR 0028).
export const ROUTES = {
  project_list: ['GET', '/api/projects'],
  project_create: ['POST', '/api/projects'],
  project_deploy: ['POST', '/api/projects/{id}/deploy'],
  project_look: ['GET', '/api/projects/{id}/look'],
  project_stop: ['POST', '/api/projects/{id}/stop'],
  deployment_read: ['GET', '/api/deployments/{id}'],
};

const NO_PROVIDER = `Ship has nowhere to run the app. Open ${BASE}, connect a free provider (or the one this project is set to), then ask for the deploy again`;
const fail = (status, message) => Object.assign(new Error(message), { status });
const ID = /^[A-Za-z0-9-]{1,64}$/;
// The same rule as ship's parseRepo, so nobody is asked to approve a repository ship would refuse. What git itself shows as the
// address (https://github.com/octo/shop.git, git@github.com:octo/shop.git) is accepted too, and ship gets octo/shop.
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

function repoOf(args) {
  const repo = typeof args?.repo === 'string' ? args.repo.trim().replace(/^(https:\/\/github\.com\/|git@github\.com:)/, '').replace(/\/$/, '').replace(/\.git$/, '') : '';
  if (!REPO.test(repo) || repo.endsWith('.git')) throw fail(400, 'repo must be a GitHub repository, written as owner/name like octo/shop. A folder on a computer has to be pushed to GitHub first');
  return repo;
}

// The rule of ship's src/app-folder.js: plain names only. null when the caller names none.
const FOLDER = /^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
function folderOf(args) {
  if (args?.folder === undefined || args.folder === null || args.folder === '') return null;
  const folder = typeof args.folder === 'string' && args.folder.length <= 200 ? args.folder.trim().replace(/^\.\//, '').replace(/\/$/, '') : '';
  if (!FOLDER.test(folder)) throw fail(400, 'folder must be a folder of the repository, like apps/web. Letters, digits, dots, - and _ work. Leave it out and Ship looks for the app itself');
  return folder;
}
const deployArgs = (args) => {
  const [repo, folder] = [repoOf(args), folderOf(args)];
  return folder ? { repo, folder } : { repo };
};

// The rule of ship's src/look.js. A page of the same app, nothing else.
const PATH = /^\/[^?#\\\s\x00-\x1f\x7f]{0,199}$/;
const BAD_PATH = 'path must be a page of the app, like /about. At most 200 characters, without spaces and without a question mark';

export function approvalSummary(action, args) {
  if (action === 'stop') {
    const { repo, folder } = deployArgs(args);
    return `Stop ${folder ? `the folder ${folder} of ` : ''}${repo} on Ship. The computer it runs on is stopped, and data the app keeps there is lost. It can be deployed again. A site without a server stays online`;
  }
  if (action !== 'deploy') return null;
  const { repo, folder } = deployArgs(args);
  return `Put ${folder ? `the folder ${folder} of ` : ''}${repo} online at a public address. While it is live, later pushes to it go online without asking again. If the repository is public, people can also find the app in Flisk Search, until you turn that off on Ship`;
}

// What is stored, approved and run: the repository, written as owner/name, and the app's folder when it is named.
export const normalizeArgs = (action, args) => (action === 'deploy' || action === 'stop' ? deployArgs(args) : args);

// The one project a stop is for. The person approves a repository, not an id they cannot read.
async function projectOf(ctx, args) {
  const { repo, folder } = deployArgs(args);
  const { projects } = await ask(ctx, 'project_list');
  if (!Array.isArray(projects)) throw fail(502, 'ship gave no readable answer');
  const found = projects.filter((p) => String(p.repo).toLowerCase() === repo.toLowerCase() && (!folder || p.folder === folder));
  if (!found.length) throw fail(400, 'no project of yours has that repository. The action projects lists them');
  if (found.length > 1) {
    const folders = foundFolders(found.map((p) => p.folder));
    throw fail(400, folders.length ? `several projects use that repository. Name the folder: ${folders.join(', ')}` : `several projects use that repository. Stop it on ${BASE}`);
  }
  if (!ID.test(found[0].id)) throw fail(502, 'ship gave no readable answer');
  return found[0];
}

// Ship's own sentence about a repository it cannot read: "Ship cannot read octo/shop. ...", ending with the link where the person
// lets Ship read a private one. With the longest name that is 300 characters, and a link that is cut off opens nothing.
const repoRefusal = (error) => cleanLog(error).trim().slice(0, 400) || `Ship cannot read this repository. Check the name, and that it holds at least one commit. If it is private, the person can let Ship read it on ${BASE}`;

async function ask(ctx, action, { id, body, query = '' } = {}) {
  const [method, path] = ROUTES[action];
  const token = await signServiceJwt(
    { iss: 'connectors', kid: ctx.key.kid, aud: BASE, login: ctx.login, githubId: ctx.githubId, action, why: 'approved' },
    ctx.key.privateKey,
    Date.now() / 1000,
  );
  let res;
  try {
    res = await ctx.fetch(BASE + path.replace('{id}', id) + query, {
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
  if (res.status === 409) throw fail(403, data?.needs === 'provider' ? NO_PROVIDER : 'a deploy of this project is still running. Wait until it ends, then ask again');
  if (res.status === 404 && action === 'project_look') throw fail(404, 'that is not one of your projects. The action projects lists their ids');
  if (res.status === 404 && action === 'project_stop') throw fail(404, 'that is not one of your projects. The action projects lists them');
  if (res.status === 404) throw fail(404, 'that is not one of your deployments. The action projects lists the id of the last one of each project');
  if (res.status === 400 && data?.needs === 'repo') throw fail(400, repoRefusal(data.error));
  if (res.status === 400 && action === 'project_look') throw fail(400, BAD_PATH);
  if (res.status === 400) throw fail(400, action === 'project_deploy' ? `ship cannot deploy this project. Open it on ${BASE} to see why` : `ship refused this repository. Try it on ${BASE} to see why`);
  if (res.status < 200 || res.status > 299) throw fail(502, `ship answered ${res.status}`);
  if (!data) throw fail(502, 'ship gave no readable answer');
  return data;
}

// What to do next, in one line, where the state alone does not say it. An agent has only these answers to go on: it is not told
// when a change it asked for was approved or refused.
const CONNECT = `connect a free provider at ${BASE}, then ask for the deploy again`;
function nextOfProject(p) {
  if (!p.deployId) return `No deployment has started. If a deploy was approved, Ship refused it, most often because no provider is connected: ${CONNECT}.`;
  if (p.status === 'failed') return 'Read this deployment for the reason.';
  if (p.sleeping) return 'The app sleeps. It starts again when somebody opens its address in a browser.';
  return null;
}
// Folder names come from the repository. Only plain ones are passed on.
const foundFolders = (list) => (Array.isArray(list) ? list.filter((f) => typeof f === 'string' && f.length <= 200 && FOLDER.test(f)).slice(0, 20) : []);
function nextOfDeployment({ status, reason, appFolders }) {
  if (status === 'stopped' || status === 'replaced') return 'This deployment no longer runs. The action projects has the state and address of the app now.';
  if (status !== 'failed') return null;
  if (/^clone failed/.test(reason)) return `Ship could not read the repository. Check the name and that the code is pushed. If it is private, the person has to let Ship read it on GitHub: ${BASE} shows the link. Then ask for the deploy again.`;
  const folders = foundFolders(appFolders);
  if (folders.length) return `The repository holds several apps: ${folders.join(', ')}. Ask the person which one to put online, then ask for the deploy again with that folder.`;
  if (/^(the repo has no folder |nothing to run in )/.test(reason)) return 'The folder is wrong. Ask for the deploy again with the folder that holds the app.';
  if (/^no free provider/.test(reason)) return `Ship has nowhere to run the app: ${CONNECT}.`;
  if (/^(start pod failed|share failed|this provider cannot)/.test(reason)) return `The computer it runs on is the problem, not the code. Ask for the deploy again in a few minutes. If it fails again, connect another free provider at ${BASE}.`;
  return 'The reason and the end of the log say what went wrong. Fix it in the repository, push, then ask for the deploy again.';
}
// The state of an app that `look` did not open, or why a page that opened may look empty.
const LITTLE_TEXT = 40;
function nextOfLook({ state, status, text, script, newest }) {
  if (state === 'sleeping') return 'The app sleeps. It starts again when somebody opens its address in a browser. Then ask again.';
  if (state === 'queued' || state === 'running') return 'The app is being deployed. Wait at least 10 seconds before asking again.';
  if (state !== 'live') return 'The app is not online. The action projects says what to do.';
  if (newest?.state === 'failed') return `This is the version before the newest deploy, which failed. Read deployment ${newest.id} for the reason.`;
  if (newest) return `This is the version before the newest deploy, ${newest.id}, which is still running. Read that deployment until it is live, then ask again.`;
  if (status < 300 && script && String(text ?? '').length < LITTLE_TEXT) return 'The page is built by its scripts in the browser of the visitor, so little text here does not mean that it is empty.';
  return null;
}
const withNext = (row, next) => (next ? { ...row, next } : row);

// The log is written by the deployed app: line breaks stay, other control and hidden characters become spaces.
const cleanLog = (log) =>
  Array.from(String(log || '')).slice(-LOG_CHARS).join('').split('\n').map((line) => line.replace(HIDDEN_CHARS, ' ')).join('\n');

// Before the person is asked: a deploy without a provider, or of a repository Ship cannot read, would only fail after their yes (ADR 0158).
// Ship away or without an answer is no refusal here: the approved call asks again.
export async function checkWrite({ action, args, env, fetch, login, githubId }) {
  const key = newestKey(env);
  if (action === 'stop' && key) {
    // Refused before the person is asked when there is nothing to stop. Ship without an answer is no refusal here.
    await projectOf({ key, fetch, login, githubId }, args).catch((e) => { if (e.status === 400) throw e; });
    return;
  }
  if (action !== 'deploy' || !key) return;
  const { repo, folder } = deployArgs(args);
  const list = await ask({ key, fetch, login, githubId }, 'project_list', { query: `?deploy=${encodeURIComponent(repo)}${folder ? `&folder=${encodeURIComponent(folder)}` : ''}` }).catch(() => null);
  if (list?.deploy?.needs === 'provider') throw fail(400, `Ship has nowhere to run the app yet. Connect a free provider and deploy it at ${BASE}/?repo=${repo}`);
  if (list?.deploy?.needs === 'repo') throw fail(400, repoRefusal(list.deploy.error));
}

export async function call({ action, args, env, fetch, login, githubId }) {
  const key = newestKey(env);
  if (!key) throw fail(503, 'ship is not configured');
  const ctx = { key, fetch, login, githubId };

  if (action === 'projects') {
    const { projects } = await ask(ctx, 'project_list');
    if (!Array.isArray(projects)) throw fail(502, 'ship gave no readable answer');
    return projects.map((p) => withNext({ id: p.id, repo: p.repo, ...(p.folder ? { folder: p.folder } : {}), status: p.status, url: p.shortDomain || p.domain || p.url || null, deployment: p.deployId }, nextOfProject(p)));
  }
  if (action === 'deployment') {
    if (typeof args?.id !== 'string' || !ID.test(args.id)) throw fail(400, 'id must be a deployment id from deploy or projects');
    const d = await ask(ctx, 'deployment_read', { id: args.id });
    return withNext({ id: d.id, project: d.projectId, status: d.status, url: d.status === 'live' ? d.shortDomain || d.domain || d.url : null, reason: d.reason && cleanLog(d.reason), startedAt: d.startedAt, log: cleanLog(d.log) }, nextOfDeployment(d));
  }
  if (action === 'look') {
    if (typeof args?.id !== 'string' || !ID.test(args.id)) throw fail(400, 'id must be a project id from projects or deploy');
    const path = args.path === undefined || args.path === null || args.path === '' ? '/' : args.path;
    if (typeof path !== 'string' || !PATH.test(path)) throw fail(400, BAD_PATH);
    const seen = await ask(ctx, 'project_look', { id: args.id, query: path === '/' ? '' : `?path=${encodeURIComponent(path)}` });
    const row = { state: seen.state };
    for (const k of ['status', 'ms', 'size', 'script']) if (seen[k] !== undefined) row[k] = seen[k];
    if (seen.newest && ID.test(seen.newest.id)) row.newest = { id: seen.newest.id, state: seen.newest.state };
    // Written by the app, as the log is.
    for (const k of ['type', 'location', 'title', 'text']) if (seen[k] !== undefined) row[k] = seen[k] && cleanLog(seen[k]);
    return withNext(row, nextOfLook({ ...seen, newest: row.newest }));
  }
  if (action === 'stop') {
    const project = await projectOf(ctx, args);
    await ask(ctx, 'project_stop', { id: project.id });
    return { stopped: true, project: project.id, repo: project.repo };
  }
  if (action === 'deploy') {
    const { repo, folder } = deployArgs(args);
    const project = await ask(ctx, 'project_create', { body: { repo, search: 'auto' } }); // 'auto': the person read about Flisk Search in the approval above (ship ADR 0057)
    if (!ID.test(project.id)) throw fail(502, 'ship gave no readable answer');
    const started = await ask(ctx, 'project_deploy', { id: project.id, body: folder ? { folder } : undefined });
    return { deployment: started.id, project: project.id, repo, ...(folder ? { folder } : {}) };
  }
  throw fail(501, 'not wired yet');
}
