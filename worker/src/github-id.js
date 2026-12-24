// The GitHub id next to each login in the vault (ADR 0136). A login can pass to someone else, the id cannot.
//
// A row gets the id when the writer knows it (an outside agent, a GitHub App webhook). The rest are filled here by asking
// GitHub which id each login has now, a few logins at a time, started by a normal request (there is no free cron, ADR 0110).
// A login whose GitHub account is newer than its oldest row was taken by someone else: its rows stay without an id.
// Nothing here logs a login or an id.

export const BATCH = 5; // GitHub allows 60 calls an hour without a key
const HOUR_MS = 3_600_000;
const TIMEOUT_MS = 5000;
const LOGIN = /^(?!anon-)[A-Za-z0-9-]{1,39}$/i;
// Each table with a login, and when a row was made (unix seconds).
const ROW_TIME = {
  grants: "CAST(strftime('%s', updated) AS INTEGER)",
  pending: 'created',
  fleet_pods: "CAST(strftime('%s', created) AS INTEGER)",
  auto_repos: "CAST(strftime('%s', updated) AS INTEGER)",
  mailboxes: 'created',
};
const TABLES = Object.keys(ROW_TIME);

// True when a row belongs to another person than the caller: both ids are known and differ. Unknown on either side: false.
export const notTheirs = (stored, known) => stored != null && known != null && stored !== known;

// Call after writing a row. A row without an id lets the fill ask about that login again.
export async function wroteRow(db, login, githubId) {
  if (githubId == null) await db.prepare('DELETE FROM github_id_checked WHERE login = ?').bind(login).run();
}

// Logins with a row that has no id, and the time (unix seconds) of each login's oldest row. Longest untried first.
const DUE = `
WITH r (login, github_id, at) AS (
  SELECT login, github_id, CAST(strftime('%s', updated) AS INTEGER) FROM grants
  UNION ALL SELECT login, github_id, created FROM pending
  UNION ALL SELECT login, github_id, CAST(strftime('%s', created) AS INTEGER) FROM fleet_pods
  UNION ALL SELECT login, github_id, CAST(strftime('%s', updated) AS INTEGER) FROM auto_repos
  UNION ALL SELECT login, github_id, created FROM agent_connections
  UNION ALL SELECT login, github_id, created FROM mailboxes
)
SELECT r.login, MIN(r.at) AS oldest FROM r LEFT JOIN github_id_checked c ON c.login = r.login
WHERE COALESCE(c.done, 0) = 0
GROUP BY r.login HAVING SUM(r.github_id IS NULL) > 0
ORDER BY COALESCE(MAX(c.tried), 0), r.login LIMIT ?`;

// The account that has this login now: {id, created} (unix seconds), null when no person has it, or {retry, limited}.
async function lookUp(fetchImpl, login) {
  let res;
  try {
    res = await fetchImpl(`https://api.github.com/users/${encodeURIComponent(login)}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'flisk-connectors' },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { retry: true };
  }
  if (res.status === 404) return null;
  if (res.status !== 200) return { retry: true, limited: res.status === 403 || res.status === 429 };
  const user = await res.json().catch(() => null);
  const created = Math.floor(Date.parse(user?.created_at) / 1000);
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0 || !Number.isFinite(created)) return { retry: true };
  return user.type === 'User' ? { id: user.id, created } : null;
}

// The rows of one person who is signed in now, before they download or delete them (person.js). Old rows under the login get the id.
// When GitHub does not say they are this person's, it throws: "that is all" would not be true.
export async function claimLogin(db, fetchImpl, { login, githubId }) {
  const olds = await Promise.all(Object.entries(ROW_TIME).map(([table, at]) =>
    db.prepare(`SELECT COUNT(*) AS n, MIN(${at}) AS oldest FROM ${table} WHERE login = ? AND github_id IS NULL`).bind(login).first()));
  if (!olds.some((o) => o.n)) return;
  const user = await lookUp(fetchImpl, login);
  const theirs = user?.id === githubId && olds.every((o) => !o.n || user.created <= o.oldest);
  if (!theirs) throw new Error('some rows have no GitHub id yet');
  await db.batch(TABLES.map((table) => db.prepare(`UPDATE ${table} SET github_id = ? WHERE login = ? AND github_id IS NULL`).bind(githubId, login)));
}

// One batch. Safe to run again, or twice at once: it only sets ids that are missing.
export async function fillGithubIds(db, fetchImpl, now) {
  const { results = [] } = await db.prepare(DUE).bind(BATCH).all();
  const mark = (login, done) =>
    db.prepare('INSERT INTO github_id_checked (login, tried, done) VALUES (?, ?, ?) ON CONFLICT(login) DO UPDATE SET tried = excluded.tried, done = excluded.done')
      .bind(login, now, done);
  let filled = 0;
  for (const { login, oldest } of results) {
    const user = LOGIN.test(login) ? await lookUp(fetchImpl, login) : null;
    if (user?.retry) {
      await mark(login, 0).run();
      if (user.limited) break;
      continue;
    }
    // Without a row time there is nothing to compare with, so the login counts as reused.
    const reused = user && !(user.created <= oldest);
    if (reused) console.log('github_id fill: a login was taken by a newer account, its rows stay without an id');
    if (!user || reused) {
      await mark(login, 1).run();
      continue;
    }
    await db.batch([
      ...TABLES.map((table) => db.prepare(`UPDATE ${table} SET github_id = ? WHERE login = ? AND github_id IS NULL`).bind(user.id, login)),
      mark(login, 1),
    ]);
    filled++;
  }
  return { asked: results.length, filled };
}

const lastRun = { hour: -1 };

// Called on every request: the first one of each hour (per isolate) starts one batch after its answer is sent.
export function startGithubIdFill(env, ctx, fetchImpl = fetch, nowMs = Date.now(), last = lastRun) {
  if (!env?.DB || !ctx) return false;
  const hour = Math.floor(nowMs / HOUR_MS);
  if (hour === last.hour) return false;
  last.hour = hour;
  ctx.waitUntil(fillGithubIds(env.DB, fetchImpl, Math.floor(nowMs / 1000)).catch(() => console.log('github_id fill failed')));
  return true;
}
