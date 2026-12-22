import { wroteRow } from './github-id.js';

// The auto_repos store for the GitHub App review bot (ADR 0102, migration 0004). A row means automatic reviews are on
// for that repo; "auto off" deletes the row. Takes the D1 binding (env.DB) as an argument; the caller decides what to do
// without one. Nothing here touches the network.

// The row for one repo, or null when automatic reviews are off there.
export async function getAutoRepo(db, repo) {
  return (await db.prepare('SELECT repo, login, updated FROM auto_repos WHERE repo = ?').bind(repo).first()) ?? null;
}

// Turns automatic reviews on (login is who asked, githubId their GitHub id when known) or off for one repo.
export async function setAutoRepo(db, { repo, login, githubId = null, on, now = new Date() }) {
  if (on) {
    await db
      .prepare('INSERT INTO auto_repos (repo, login, updated, github_id) VALUES (?, ?, ?, ?) ON CONFLICT(repo) DO UPDATE SET login = excluded.login, github_id = excluded.github_id, updated = excluded.updated')
      .bind(repo, login, now.toISOString(), githubId)
      .run();
    await wroteRow(db, login, githubId);
    return;
  }
  await db.prepare('DELETE FROM auto_repos WHERE repo = ?').bind(repo).run();
}
