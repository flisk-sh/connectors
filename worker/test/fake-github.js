// A small GitHub in memory, for the tests of github-code.js and for github-stand.js: one repository with real commits, branches and pull
// requests. It answers what the connector asks, and throws for anything else.
const hex = (n) => n.toString(16).padStart(40, '0');

// commits: sha -> {parents, files: {path: {text, mode}}}
const file = (text, mode = '100644') => ({ text, mode });
const SHOP = {
  'index.html': file('<h1>Shop</h1>\n<p>Price: 10</p>\n<p>Open</p>\n'), 'run.sh': file('#!/bin/sh\necho hi\n', '100755'), 'link': file('index.html', '120000'),
  'src/a.js': file('export const a = 1;\n'), '.github/workflows/ci.yml': file('on: push\n'), '.env': file('A=1\n'), 'logo.png': file('\u0000PNG'),
};

/** files: path -> {text, mode} */
export function createGithub({ repo: REPO = 'alice/shop', files: start = SHOP } = {}) {
  const owner = REPO.split('/')[0];
  let n = 1;
  const first = hex(n++);
  const g = {
    calls: [], first, expiresIn: 28800, tokenCalls: [], ended: [], failPull: false, beforeSave: null,
    info: { default_branch: 'main', private: true, permissions: { push: true } },
    installs: [{ id: 7, account: { login: owner }, repository_selection: 'selected', permissions: { contents: 'write', pull_requests: 'write' } }],
    chosen: [{ full_name: REPO }],
    commits: { [first]: { parents: [], files: start } },
    branches: { main: first }, trees: {}, pulls: [],
    commitTo(branch, files) { const sha = hex(n++); const parent = g.branches[branch]; g.commits[sha] = { parents: [parent], files: { ...g.commits[parent].files, ...files } }; g.branches[branch] = sha; return sha; },
    file,
    writes: () => g.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/repos/')),
  };
  const blobs = {};
  const blobOf = (f) => { const sha = hex(0xb10b0000 + (Object.values(blobs).indexOf(f) + 1 || Object.keys(blobs).length + 1)); blobs[sha] = f; return sha; };
  const ancestors = (sha) => (sha ? [sha, ...g.commits[sha].parents.flatMap(ancestors)] : []);
  const answer = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
  g.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method || 'GET';
    if (u.host === 'github.com') {
      const body = Object.fromEntries(new URLSearchParams(init.body));
      g.tokenCalls.push(body);
      return answer({ access_token: `ghu_${g.tokenCalls.length}`, refresh_token: g.expiresIn ? `ghr_${g.tokenCalls.length}` : undefined, expires_in: g.expiresIn });
    }
    const body = init.body ? JSON.parse(init.body) : undefined;
    g.calls.push({ method, path: u.pathname, body, auth: init.headers.authorization });
    if (method === 'DELETE' && u.pathname.startsWith('/applications/')) { g.ended.push({ path: u.pathname, auth: init.headers.authorization, ...body }); return answer(null, 204); }
    if (u.pathname === '/user/installations') return answer({ installations: g.installs });
    if (/^\/user\/installations\/\d+\/repositories$/.test(u.pathname)) return answer({ repositories: g.chosen });
    if (!u.pathname.startsWith(`/repos/${REPO}`)) return answer({}, 404);
    const p = decodeURIComponent(u.pathname.slice(`/repos/${REPO}`.length));
    let m;
    if (method === 'GET') {
      if (p === '') return answer(g.info);
      if ((m = p.match(/^\/git\/ref\/heads\/(.+)$/))) return g.branches[m[1]] ? answer({ object: { sha: g.branches[m[1]] } }) : answer({}, 404);
      if ((m = p.match(/^\/git\/commits\/(\w+)$/))) return g.commits[m[1]] ? answer({ tree: { sha: m[1] } }) : answer({}, 404);
      if ((m = p.match(/^\/git\/trees\/(\w+)$/))) {
        const files = g.commits[m[1]].files;
        const dirs = new Set(Object.keys(files).flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))));
        return answer({ truncated: false, tree: [...[...dirs].map((path) => ({ path, type: 'tree', mode: '040000' })), ...Object.entries(files).map(([path, f]) => ({ path, type: 'blob', mode: f.mode, sha: blobOf(f), size: f.text.length }))] });
      }
      if ((m = p.match(/^\/git\/blobs\/(\w+)$/))) return new Response(blobs[m[1]].text);
      if ((m = p.match(/^\/contents\/(.+)$/))) { const f = g.commits[u.searchParams.get('ref')]?.files[m[1]]; return f ? new Response(f.text) : answer({}, 404); }
      if ((m = p.match(/^\/compare\/(.+)\.\.\.(\w+)$/))) return g.commits[m[2]] ? answer({ status: ancestors(g.branches[m[1]]).includes(m[2]) ? 'behind' : 'diverged' }) : answer({}, 404);
      if (p === '/pulls') return answer(g.pulls.filter((x) => `${owner}:${x.head}` === u.searchParams.get('head')));
    }
    if (p === '/git/trees') {
      const files = { ...g.commits[body.base_tree].files };
      for (const f of body.tree) { if (f.sha === null) delete files[f.path]; else files[f.path] = { text: f.content, mode: f.mode }; }
      const sha = hex(n++); g.trees[sha] = files; return answer({ sha }, 201);
    }
    if (p === '/git/commits') { const sha = hex(n++); g.commits[sha] = { parents: body.parents, files: g.trees[body.tree], message: body.message }; g.beforeSave?.(); return answer({ sha }, 201); }
    if (p === '/git/refs') { const b = body.ref.replace('refs/heads/', ''); if (g.branches[b]) return answer({}, 422); g.branches[b] = body.sha; return answer({}, 201); }
    if ((m = p.match(/^\/git\/refs\/heads\/(.+)$/)) && method === 'PATCH') {
      if (body.force !== false || !ancestors(body.sha).includes(g.branches[m[1]])) return answer({}, 422);
      g.branches[m[1]] = body.sha; return answer({});
    }
    if (p === '/pulls' && method === 'POST') {
      if (g.failPull) return answer({}, 422);
      const pull = { number: g.pulls.length + 1, html_url: `https://github.com/${REPO}/pull/${g.pulls.length + 1}`, ...body }; g.pulls.push(pull); return answer(pull, 201);
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  return g;
}
