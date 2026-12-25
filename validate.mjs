// Checks every connectors/*.json. Run: node validate.mjs
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const AUTH = ['none', 'login.flisk.si', 'fleet-key', 'host-key', 'github-oauth', 'linear-oauth', 'google-oauth', 'google-api-key', 'notion-oauth', 'github-app', 'slack-oauth', 'thor-oauth', 'local-pairing', 'service-jwt'];
export const ACCESS = ['read', 'write', 'spend'];
// oauth: the user approves once on the provider page. user-key: the user pastes a key once (sealed in the vault).
// platform: Flisk's own key, held by that service's vault. none: no auth.
// local: run by the app on the person's side, never by the gateway (ADR 0121).
export const KINDS = ['oauth', 'user-key', 'platform', 'none', 'local'];
// A GraphQL read must name its operation, and the name must not look like a mutation.
// A connector with no adapter (worker/src/adapters/<name>.js) runs its reads through the generic GET transport, which
// takes only an absolute https URL. A relative GET path would answer 501 "not wired yet" at run time.
const hasAdapter = (name) => existsSync(join(dirname(fileURLToPath(import.meta.url)), 'worker', 'src', 'adapters', `${name}.js`));
export const MUTATION_NAME = /^(Cart|Create|Add|Update|Remove|Delete|Set|Checkout|Pay|Order|Place|Submit)/i;

// A coding agent is described by exactly these (ADR 0122). What is run (command line, environment, tools) belongs to the app's
// adapter, so this file cannot widen what an agent may do.
export const AGENT_FIELDS = {
  protocol: /^[a-z][a-z0-9-]*$/,
  minVersion: /^\d+\.\d+\.\d+$/,
  signIn: /^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/, // shown to the person, never run: plain words, no flags or shell syntax
};
const RUN_KEYS = /^(command|args|argv|env|keepEnv|tools|modes)$/i;
const keysOf = (v) => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [...(Array.isArray(v) ? [] : [k]), ...keysOf(x)]) : []);

// A local connector is a description of something the app runs on the person's side (ADR 0121). The gateway never calls it.
export function localProblems(m) {
  const out = [];
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(m.origin || '')) out.push('a local connector origin must be http://127.0.0.1:<port>');
  if (m.auth !== 'local-pairing') out.push('a local connector uses auth local-pairing');
  for (const k of ['oauth', 'connect', 'platformEnv', 'mcp']) if (m[k] !== undefined) out.push(`a local connector must not have ${k}`);
  if (JSON.stringify(m).match(/"[^"]*(secret|token|password|apikey)[^"]*"\s*:/i)) out.push('a local connector holds no secret or token');
  const l = m.login;
  if (l !== undefined) {
    for (const k of ['id', 'provider', 'providerName', 'setup']) if (typeof l?.[k] !== 'string' || !l[k]) out.push(`login.${k} is required`);
    if (!/^https:\/\/[a-z0-9.-]+\.flisk\.si\/[a-z0-9/_-]*$/.test(l?.runner || '')) out.push('login.runner must be an https page on a flisk.si host');
    if (!Array.isArray(l?.models) || !l.models.length) out.push('login.models must be a non-empty list');
    else for (const x of l.models) {
      if (!x?.id || !x?.name || !x?.description) out.push(`login model ${x?.id || '?'} needs id, name and description`);
      // An adapter may pass the id to a program, so it must not read as a flag.
      if (x?.id && !/^[a-z0-9][a-z0-9._-]*$/.test(x.id)) out.push(`login model ${x.id}: id must be a plain name`);
    }
  }
  for (const k of keysOf(m)) if (RUN_KEYS.test(k)) out.push(`a local connector does not say what to run (${k}): the app's adapter owns that`);
  const a = m.agent;
  if (a !== undefined) {
    if (l === undefined) out.push('an agent needs a login block (it holds the models)');
    for (const [k, ok] of Object.entries(AGENT_FIELDS)) if (typeof a?.[k] !== 'string' || !ok.test(a[k])) out.push(`agent.${k} is missing or not allowed`);
    for (const k of Object.keys(a ?? {})) if (!Object.hasOwn(AGENT_FIELDS, k)) out.push(`agent.${k} is not a field of an agent`);
    if (!m.capabilities.some((c) => c.uses === 'agent')) out.push('an agent block needs a capability that uses it');
  }
  const seen = new Set();
  for (const c of m.capabilities) {
    if (!c.id || !c.title || !c.does) out.push(`${c.id || '?'}: needs id, title and does`);
    if (seen.has(c.id)) out.push(`${c.id}: id is used twice`);
    seen.add(c.id);
    if (c.runs !== 'client') out.push(`${c.id}: a local capability runs on the client (runs: "client")`);
    if (c.http !== undefined) out.push(`${c.id}: a local capability has no http route`);
    if (c.uses !== undefined && (c.uses !== 'agent' || a === undefined)) out.push(`${c.id}: uses is only "agent", on a connector with an agent block`);
    if (c.access !== 'read' && !(c.access === 'write' && c.uses === 'agent' && a !== undefined)) out.push(`${c.id}: a local capability is read only, or write when it uses the agent`);
  }
  return out;
}

export function problems(file, m) {
  const out = [];
  if (`${m.service}.json` !== file) out.push('service must match the file name');
  if (m.kind === 'local') return Array.isArray(m.capabilities) && m.capabilities.length ? [...out, ...localProblems(m)] : [...out, 'capabilities must be a non-empty list'];
  for (const c of m.capabilities || []) for (const k of ['runs', 'uses']) if (c[k] !== undefined) out.push(`${c.id || '?'}: ${k} is only for kind local`);
  if (m.agent !== undefined) out.push('agent is only for kind local');
  if (!/^https:\/\//.test(m.origin || '')) out.push('origin must be an https address');
  if (!AUTH.includes(m.auth)) out.push(`auth must be one of: ${AUTH.join(', ')}`);
  if (!KINDS.includes(m.kind)) out.push(`kind is required and must be one of: ${KINDS.join(', ')}`);
  if (m.kind === 'oauth' && m.oauth === undefined) out.push('kind oauth needs an oauth block');
  if ((m.kind === 'platform' || m.kind === 'none') && m.oauth !== undefined) out.push(`kind ${m.kind} must not have an oauth block`);
  if (!Array.isArray(m.capabilities) || !m.capabilities.length) return [...out, 'capabilities must be a non-empty list'];
  if (m.auth === 'login.flisk.si' && m.kind !== 'user-key') out.push('auth login.flisk.si is only for kind user-key');
  if (m.auth === 'login.flisk.si' && !m.connect) out.push('connect is required when auth is login.flisk.si');
  if (m.connect !== undefined && (m.kind !== 'user-key' || m.auth !== 'login.flisk.si')) out.push('connect is only for kind user-key with auth login.flisk.si');
  if (m.platformEnv !== undefined && (!Array.isArray(m.platformEnv) || m.platformEnv.some((n) => !/^[A-Z][A-Z0-9_]*$/.test(n)))) out.push('platformEnv must be a list of env var names (UPPER_CASE)');
  if (m.oauth !== undefined) {
    const o = m.oauth;
    if (m.kind !== 'oauth') out.push('oauth is only for kind oauth (the user approves once on the provider page)');
    // A registered app (ADR 0160) names the Worker secrets that hold its id and secret. Every other client is public.
    if (o?.app !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(o.app)) out.push('oauth.app must be the start of an env var name (UPPER_CASE)');
    if (o?.maxDays !== undefined && (!Number.isInteger(o.maxDays) || o.maxDays < 1)) out.push('oauth.maxDays must be a whole number of days');
    for (const k of ['authorize', 'token', ...(o?.app ? [] : ['client']), 'redirect']) if (!/^https:\/\//.test(o?.[k] || '')) out.push(`oauth.${k} must be an https address`);
    if (o?.pkce !== 'S256') out.push('oauth.pkce must be S256 (public client, no secret)');
    if (o && Object.keys(o).some((k) => /secret|key|password/i.test(k))) out.push('oauth must not hold a secret');
  }
  const seen = new Set();
  for (const c of m.capabilities) {
    if (!c.id || !c.title || !c.does) out.push(`${c.id || '?'}: needs id, title and does`);
    if (m.oauth && m.mcp && c.access === 'read' && typeof c.mcpTool !== 'string') out.push(`${c.id}: a read on an MCP connector names its mcpTool (the gateway allows only these)`);
    if (seen.has(c.id)) out.push(`${c.id}: id is used twice`);
    seen.add(c.id);
    if (c.adapterOnly !== undefined && (c.adapterOnly !== true || !hasAdapter(m.service))) out.push(`${c.id}: adapterOnly is only true on a connector with an adapter`);
    if (!c.adapterOnly && !/^(GET|POST|PUT|PATCH|DELETE) (\/|https:\/\/)/.test(c.http || '')) out.push(`${c.id}: http must be a method and a path, or GET and an absolute https URL`);
    // A kind none connector with no adapter runs its GET reads through the generic transport, which takes only an absolute URL.
    if (m.kind === 'none' && /^GET \//.test(c.http || '') && !hasAdapter(m.service)) out.push(`${c.id}: a kind none connector with no adapter needs an absolute https GET (the generic transport does not resolve a relative path)`);
    // An absolute URL is the generic GET transport (kind none, a read, no mcpTool): only GET, only read, only kind none.
    if (/^[A-Z]+ https:\/\//.test(c.http || '') && (!/^GET https:\/\//.test(c.http) || c.access !== 'read' || m.kind !== 'none' || c.mcpTool !== undefined)) out.push(`${c.id}: an absolute https http must be a GET read on a kind none connector with no mcpTool`);
    if (c.defaults !== undefined) {
      const ok = c.defaults && typeof c.defaults === 'object' && !Array.isArray(c.defaults);
      if (!ok) out.push(`${c.id}: defaults must be an object of parameter to value`);
      else for (const [k, v] of Object.entries(c.defaults)) {
        if (typeof v !== 'string' || !v) out.push(`${c.id}: default ${k} must be a non-empty string`);
        if (!new RegExp(`\\{${k}\\}`).test(c.http || '')) out.push(`${c.id}: default ${k} is not a {${k}} placeholder of its http URL`);
      }
    }
    // needsToken: false marks a capability that makes no upstream call, so the gateway runs it with no vault token.
    if (c.needsToken !== undefined && typeof c.needsToken !== 'boolean') out.push(`${c.id}: needsToken must be true or false`);
    if (!ACCESS.includes(c.access)) out.push(`${c.id}: access must be read, write or spend`);
    if (!c.adapterOnly && c.access === 'read' && !/^GET /.test(c.http || '') && !(c.graphql === true && /^POST /.test(c.http || '')) && !(c.postRead === true && /^POST \//.test(c.http || ''))) out.push(`${c.id}: a read action must use GET (a GraphQL read may POST when it says graphql: true; a provider search that is a POST says postRead: true and has an adapter)`);
    // public: true lets a guest (no sign-in) run the read. Only a platform read may be public (the catalog says it needs no account).
    if (c.public !== undefined && (c.public !== true || c.access !== 'read' || m.kind !== 'platform')) out.push(`${c.id}: public is only true on a read of a kind platform connector`);
    // othersData: true marks a read of other people's data: an outside agent needs its own tick for it (ADR 0134).
    if (c.othersData !== undefined && (c.othersData !== true || c.access !== 'read' || typeof m.othersData !== 'string')) out.push(`${c.id}: othersData is only true on a read of a connector with an othersData note`);
    if (c.postRead !== undefined && (c.postRead !== true || c.access !== 'read' || m.kind !== 'oauth' || !/^POST \//.test(c.http || ''))) out.push(`${c.id}: postRead is only true on a read POST path of a kind oauth connector`);
    if (c.agents !== undefined && c.agents !== false) out.push(`${c.id}: agents is only false (not offered to outside agents)`);
    if (c.graphql === true && !/^POST /.test(c.http || '')) out.push(`${c.id}: graphql: true needs a POST`);
    if (c.access === 'read' && c.graphql === true) {
      const op = c.input && c.input.operation;
      // Every GraphQL read pins its query name in the catalog, for every service.
      if (typeof op !== 'string' || !op) out.push(`${c.id}: a GraphQL read needs input.operation (a query name)`);
      else if (MUTATION_NAME.test(op)) out.push(`${c.id}: operation ${op} looks like a mutation, so it cannot be read`);
    }
    if (m.service === 'commerce') {
      if (/pay|order/i.test(c.id || '')) out.push(`${c.id}: commerce has no pay or order action (checkout is Thor hosted)`);
      // A product publish or update changes the owner's store, so it always waits for the approver (ADR 0005, ADR 0106).
      if (/publish|update/i.test(c.id || '') && c.access !== 'write') out.push(`${c.id}: a publish or update on commerce must be access write (it waits for an approval)`);
      // Every write names a readable summary, so the approver sees what will be done.
      if (c.access === 'write' && typeof c.summary !== 'string') out.push(`${c.id}: a write on commerce needs a summary template for the approver`);
      for (const k of Object.keys(c.input || {})) if (/price|amount|total/i.test(k)) out.push(`${c.id}: input ${k} looks like a price; Thor computes every price`);
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'connectors');
  let bad = 0;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const found = problems(file, JSON.parse(readFileSync(join(dir, file), 'utf8')));
    for (const p of found) console.error(`${file}: ${p}`);
    if (!found.length) console.log(`${file}: ok`);
    bad += found.length;
  }
  process.exit(bad ? 1 : 0);
}
