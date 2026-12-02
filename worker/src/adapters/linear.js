// Linear (GraphQL at api.linear.app). Ported from chat's src/connectors.js runLinear (ADR 0101).
// Reads: list_my_issues (MyIssues), get_issue (GetIssue). Writes: create_issue, close_issue, assign_issue.
// Every query and mutation is pinned here by name: the catalog names the read operations, nothing else goes upstream.
// A write gets checkWrite first: the reads its call would make (the create's team, the close's or assign's issue, the assign's person),
// so a refusal is answered before anything is parked.
// The gateway runs writes only after the person approves them (pending), then calls this adapter once.
// The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

const GRAPHQL = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 12000;
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,7}$/;
const TEAM_KEY = /^[A-Za-z][A-Za-z0-9]{1,9}$/;
const MAX_TITLE = 250;
const MAX_NAME = 60;

// The pinned GraphQL documents. Names are fixed; variables carry the input.
const OPS = {
  MyIssues:
    'query MyIssues { viewer { name assignedIssues(first: 10, filter: { state: { type: { nin: ["completed", "canceled"] } } }, orderBy: updatedAt) { nodes { identifier title url priorityLabel state { name } } } } }',
  GetIssue:
    'query GetIssue($id: String!) { issue(id: $id) { identifier title url description priorityLabel state { name } assignee { name } team { key } labels { nodes { name } } } }',
  LinearTeams: 'query LinearTeams { teams(first: 50) { nodes { id key name } } }',
  IssueForUpdate:
    'query IssueForUpdate($id: String!) { issue(id: $id) { id identifier title url state { type name } team { states { nodes { id name type } } } } }',
  Viewer: 'query Viewer { viewer { id name } }',
  FindUsers:
    'query FindUsers($t: String!) { users(first: 6, filter: { active: { eq: true }, or: [{ name: { containsIgnoreCase: $t } }, { displayName: { containsIgnoreCase: $t } }, { email: { eq: $t } }] }) { nodes { id name } } }',
  CreateIssue:
    'mutation CreateIssue($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier title url } } }',
  UpdateIssue:
    'mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
};

const badInput = (message) => Object.assign(new Error(message), { status: 400 });
// The team key the person named, trimmed and upper-cased; '' when none is named (team omitted, or an empty string).
// Only a string that is a team key passes: null, an array, a boolean, a number, an object or a malformed key is refused 400
// before anything is parked or sent.
const teamWanted = (team) => {
  if (team === undefined) return '';
  if (typeof team !== 'string') throw badInput('team must be a team key such as ENG');
  const want = team.trim().toUpperCase();
  if (want && !TEAM_KEY.test(want)) throw badInput('team must be a team key such as ENG');
  return want;
};
const reconnect = () => Object.assign(new Error('Linear does not accept the connection. Reconnect Linear.'), { status: 401 });
// Cuts to n code points, not UTF-16 units: a slice through an emoji (a surrogate pair) would leave a lone surrogate.
const clip = (s, n) => Array.from(String(s ?? '')).slice(0, n).join('');

// The header rule: a personal API key (lin_api_...) is sent as it is; anything else is an OAuth access token, sent as Bearer.
// chat stored OAuth tokens with an "oauth:" marker, so that marker is stripped here too.
export function authorization(token) {
  const t = String(token || '');
  if (t.startsWith('lin_api_')) return t;
  return `Bearer ${t.startsWith('oauth:') ? t.slice(6) : t}`;
}

// One GraphQL call. Throws: status 401 when Linear refuses the token (the gateway then asks to reconnect),
// a plain Error (502 upstream) for a network failure, a non-JSON answer, or a GraphQL error.
// Returns the data object. Callers that expect "not found" read the error text themselves: see notFound().
async function gql(fetchImpl, token, op, variables = {}) {
  let res;
  try {
    res = await fetchImpl(GRAPHQL, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', authorization: authorization(token), 'user-agent': 'flisk-connectors' },
      body: JSON.stringify({ query: OPS[op], variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('Linear did not answer. Try again in a minute.');
  }
  const j = await res.json().catch(() => null);
  const msg = clip(j?.errors?.[0]?.message, 150);
  if (res.status === 401 || res.status === 403 || /authenticat|api key/i.test(msg)) throw reconnect();
  if (!res.ok || !j || (Array.isArray(j.errors) && j.errors.length)) throw new Error(msg || `Linear answered ${res.status}.`);
  return j.data || {};
}

const notFound = (err) => /not found|entity/i.test(String(err?.message || ''));

const issueKey = (key) => {
  const id = typeof key === 'string' ? key.trim() : '';
  if (!ISSUE_KEY.test(id)) throw badInput('key must be an issue key such as ENG-123');
  return id.toUpperCase();
};

async function listMyIssues(ctx) {
  const d = await gql(ctx.fetch, ctx.token, 'MyIssues');
  const nodes = d.viewer?.assignedIssues?.nodes || [];
  return {
    issues: nodes.map((n) => ({
      identifier: clip(n.identifier, 32),
      title: clip(n.title, 200),
      url: clip(n.url, 300),
      priority: clip(n.priorityLabel, 50),
      state: clip(n.state?.name, 100),
    })),
  };
}

// A read: an unknown key is null, not an error.
async function getIssue(args, ctx) {
  const id = issueKey(args.key);
  let d;
  try {
    d = await gql(ctx.fetch, ctx.token, 'GetIssue', { id });
  } catch (err) {
    if (notFound(err)) return null;
    throw err;
  }
  const n = d.issue;
  if (!n) return null;
  return {
    identifier: clip(n.identifier, 32),
    title: clip(n.title, 300),
    url: clip(n.url, 300),
    description: clip(n.description, 4000),
    priority: clip(n.priorityLabel, 50),
    state: clip(n.state?.name, 100),
    assignee: clip(n.assignee?.name, 200) || null,
    team: clip(n.team?.key, 20),
    labels: (n.labels?.nodes || []).map((l) => clip(l.name, 100)).slice(0, 20),
  };
}

// The team a create uses: the one named, or the only team the person is in. One read (LinearTeams). Anything else is a refusal (400)
// that lists the person's teams, so the same check answers at request time (checkWrite) and at approve time.
async function resolveTeam(ctx, args) {
  const want = teamWanted(args.team);
  const teams = ((await gql(ctx.fetch, ctx.token, 'LinearTeams')).teams?.nodes) || [];
  const keys = teams.map((x) => x.key).join(', ');
  if (want) {
    const named = teams.find((x) => String(x.key).toUpperCase() === want);
    if (!named) throw badInput(teams.length ? `Linear has no team ${want}. Your teams: ${keys}.` : `Linear has no team ${want}. You are not in any Linear team.`);
    return named;
  }
  if (teams.length === 0) throw badInput('Your Linear account has no team to create an issue in.');
  if (teams.length > 1) throw badInput(`You are in more than one Linear team (${keys}). Name the team key.`);
  return teams[0];
}

async function createIssue(args, ctx) {
  const title = clip(typeof args.title === 'string' ? args.title.trim() : '', MAX_TITLE);
  if (!title) throw badInput('title is required');
  const team = await resolveTeam(ctx, args);
  const d = await gql(ctx.fetch, ctx.token, 'CreateIssue', { input: { teamId: team.id, title } });
  const n = d.issueCreate?.issue;
  if (!d.issueCreate?.success || !n) throw new Error('Linear did not create the issue.');
  return { identifier: String(n.identifier || ''), title: clip(n.title, 300), url: String(n.url || ''), team: team.key };
}

// Loads the issue for a write. An unknown key is a refusal (400), since a write names something that must exist.
async function issueForWrite(ctx, id) {
  let d;
  try {
    d = await gql(ctx.fetch, ctx.token, 'IssueForUpdate', { id });
  } catch (err) {
    if (notFound(err)) throw badInput(`Linear has no issue ${id}.`);
    throw err;
  }
  if (!d.issue) throw badInput(`Linear has no issue ${id}.`);
  return d.issue;
}

// The state a close moves the issue to: null when it is already completed. Refused 400 when the issue's team has no completed state.
// Shared by checkWrite (request time) and closeIssue (approve time).
function closeTarget(n) {
  if (n.state?.type === 'completed') return null;
  const states = n.team?.states?.nodes || [];
  const done = states.find((x) => x.type === 'completed' && /^done$/i.test(x.name)) || states.find((x) => x.type === 'completed');
  if (!done) throw badInput(`${n.identifier} has no done state in its team.`);
  return done;
}

async function closeIssue(args, ctx) {
  const id = issueKey(args.key);
  const n = await issueForWrite(ctx, id);
  const done = closeTarget(n);
  if (!done) return { identifier: n.identifier, state: n.state?.name || 'Done', alreadyDone: true };
  const u = await gql(ctx.fetch, ctx.token, 'UpdateIssue', { id: n.id, input: { stateId: done.id } });
  if (!u.issueUpdate?.success) throw new Error('Linear did not change the issue.');
  return { identifier: n.identifier, state: done.name, alreadyDone: false };
}

// The person an assign names. "me" is the signed-in person. A name is matched against active users: one match, or one exact name, is taken.
// Refused 400 when nobody or more than one person matches. Shared by checkWrite (request time) and assignIssue (approve time).
async function resolvePerson(ctx, to) {
  let people;
  if (/^me$/i.test(to)) {
    people = [(await gql(ctx.fetch, ctx.token, 'Viewer')).viewer].filter(Boolean);
  } else {
    people = (await gql(ctx.fetch, ctx.token, 'FindUsers', { t: to })).users?.nodes || [];
  }
  const exact = people.filter((x) => String(x.name).toLowerCase() === to.toLowerCase());
  const one = people.length === 1 ? people[0] : exact.length === 1 ? exact[0] : null;
  if (!one) {
    // The names are not echoed: Linear users set their own display names, so they are upstream text that would reach the calling model
    // unwrapped in this 400 message. The count and the caller's own text are enough to ask for the full name.
    throw badInput(people.length ? `More than one person matches "${to}" (${people.length} people). Use the full name.` : `Nobody in Linear matches "${to}".`);
  }
  return one;
}

// "me" is the signed-in person. A name is matched against active users (resolvePerson). An empty "to" clears the assignee.
async function assignIssue(args, ctx) {
  const id = issueKey(args.key);
  const to = clip(typeof args.to === 'string' ? args.to.trim() : '', MAX_NAME);
  const n = await issueForWrite(ctx, id);
  if (!to) {
    const u = await gql(ctx.fetch, ctx.token, 'UpdateIssue', { id: n.id, input: { assigneeId: null } });
    if (!u.issueUpdate?.success) throw new Error('Linear did not change the issue.');
    return { identifier: n.identifier, assignee: null };
  }
  const one = await resolvePerson(ctx, to);
  const u = await gql(ctx.fetch, ctx.token, 'UpdateIssue', { id: n.id, input: { assigneeId: one.id } });
  if (!u.issueUpdate?.success) throw new Error('Linear did not change the issue.');
  return { identifier: n.identifier, assignee: one.name };
}

// The line a person reads before approving a Linear write (stored on the pending record, ADR 0110). Pure: no fetch. It checks the
// args the way the call does and throws 400 for bad args. The team is not known here: checkWrite resolves it with a read before the
// write is parked, so an approval line is only ever shown for a create that has a team.
// Reads and unknown actions return null (the catalog's summary is used, and the call path refuses unknown actions).
// Values from the caller are shown on one line: control characters become spaces, and each value is cut short.
const oneLine = (s, n) => Array.from(String(s).replace(/[\u0000-\u001f\u007f]/g, ' ')).slice(0, n).join('');

export function approvalSummary(action, args) {
  const input = args && typeof args === 'object' ? args : {};
  if (action === 'create_issue') {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) throw badInput('title is required');
    const want = teamWanted(input.team);
    // The title is model-supplied, so it is JSON-encoded inside the quotes: a `"` in it becomes `\"` and the quoted segment stays one
    // segment, so the line cannot be read as naming some other team or action. The default team is stated by name in the line.
    const quoted = JSON.stringify(oneLine(title, MAX_TITLE));
    return `Create a Linear issue titled ${quoted}${want ? ` in team ${want}` : ' in your default Linear team (the only team you are in)'}`;
  }
  if (action === 'close_issue') {
    const key = issueKey(input.key);
    return `Close Linear issue ${key} (move it to its team's Done state)`;
  }
  if (action === 'assign_issue') {
    const key = issueKey(input.key);
    if (input.to !== undefined && input.to !== null && typeof input.to !== 'string') throw badInput('to must be a name, me, or empty');
    const to = typeof input.to === 'string' ? oneLine(input.to.trim(), MAX_NAME) : '';
    return to ? `Assign Linear issue ${key} to ${/^me$/i.test(to) ? 'you' : to}` : `Clear the assignee of Linear issue ${key}`;
  }
  return null;
}

// The gateway calls this before a write is parked, with the same token the call would use. It makes the same reads the call makes before
// its write (the team of a create; the issue and the person of an assign; the issue and its done state of a close) and throws 400 when
// Linear would refuse it, so nobody approves a line that cannot succeed. Reads and the actions it does not check return nothing.
export async function checkWrite({ action, args, fetch: fetchImpl, token }) {
  if (action !== 'create_issue' && action !== 'close_issue' && action !== 'assign_issue') return;
  const input = args && typeof args === 'object' ? args : {};
  if (!token) throw reconnect();
  const ctx = { fetch: fetchImpl, token };
  if (action === 'create_issue') {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) throw badInput('title is required');
    await resolveTeam(ctx, input);
    return;
  }
  const n = await issueForWrite(ctx, issueKey(input.key));
  if (action === 'close_issue') {
    closeTarget(n);
    return;
  }
  const to = clip(typeof input.to === 'string' ? input.to.trim() : '', MAX_NAME);
  if (to) await resolvePerson(ctx, to);
}

// The gateway calls this. action is the catalog id; anything else is refused. token is the user's Linear token.
export async function call({ action, args, fetch: fetchImpl, token }) {
  const input = args && typeof args === 'object' ? args : {};
  if (!token) throw reconnect();
  const ctx = { fetch: fetchImpl, token };
  if (action === 'list_my_issues') return listMyIssues(ctx);
  if (action === 'get_issue') return getIssue(input, ctx);
  if (action === 'create_issue') return createIssue(input, ctx);
  if (action === 'close_issue') return closeIssue(input, ctx);
  if (action === 'assign_issue') return assignIssue(input, ctx);
  throw badInput(`unknown linear action: ${action}`);
}
