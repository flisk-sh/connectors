// GitHub phrase parser, ported verbatim from chat's src/plugin-github.js (ADR 0102). Parses plain-text commands:
// "open my pull requests", "open pr 12", "open pr flisk-sh/chat#12", "show issue 7 in flisk-sh/chat", "open flisk-sh/chat#12".
// Matched word by word (case-insensitive): no regex backtracking, and every command starts with a fixed verb, so
// questions ("how do I open a pr") and code requests never match.
// Apps turn the result into gateway calls: my-prs -> github.my_pull_requests; get-pr -> github.get_pull_request
// {repo, number}; get-issue -> github.get_issue; get-item (a bare owner/repo#n, pull request or issue) -> get_pull_request
// and get_issue; a number with no repo -> github.find_item_repo first.
import { words } from './words.js';

const NUMBER = /^(?:([\w.-]{1,100}\/[\w.-]{1,100})#|#?)(\d{1,7})[.,!?]*$/;
const REPO = /^([\w.-]{1,100}\/[\w.-]{1,100})[.,!?]*$/;

// "12", "#12", "owner/repo#12" or "12 in owner/repo": { number, repo? }, or null.
function target(t) {
  if (t.length === 1) {
    const m = t[0].match(NUMBER);
    return m ? { number: Number.parseInt(m[2], 10), ...(m[1] ? { repo: m[1] } : {}) } : null;
  }
  if (t.length === 3 && ['in', 'of', 'on'].includes(t[1].toLowerCase())) {
    const n = t[0].match(NUMBER);
    const r = t[2].match(REPO);
    return n && !n[1] && r ? { number: Number.parseInt(n[2], 10), repo: r[1] } : null;
  }
  return null;
}

// {cmd: 'my-prs'} | {cmd: 'get-pr' | 'get-issue' | 'get-item', number, repo?} for a GitHub command, or null.
export function parseGithubCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 120) return null;
  const w = words(raw);
  const l = w.map((x) => x.toLowerCase().replace(/[.,!?]+$/, ''));
  const verb = l[0];

  if (['open', 'show'].includes(verb) && l.length === 4 && l[1] === 'my' && l[2] === 'pull' && l[3] === 'requests') return { cmd: 'my-prs' };

  if (!['check', 'open', 'show', 'review'].includes(verb)) return null;
  let i = 1;
  if (l[i] === 'github') i++;
  let kind = '';
  if (l[i] === 'pr') { kind = 'get-pr'; i++; } else if (l[i] === 'pull' && l[i + 1] === 'request') { kind = 'get-pr'; i += 2; } else if (l[i] === 'issue' && verb !== 'review') { kind = 'get-issue'; i++; }
  if (!kind) {
    // "open flisk-sh/chat#12": a pull request or an issue, whichever it is.
    const t = w.length === 2 ? target(w.slice(1)) : null;
    return t?.repo && verb !== 'review' ? { cmd: 'get-item', ...t } : null;
  }
  const t = target(w.slice(i));
  return t ? { cmd: kind, ...t } : null;
}
