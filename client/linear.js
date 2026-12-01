// Linear phrase parser, ported from chat's src/plugin-linear.js (ADR 0101). Used by any app that wants the fixed phrases.
// "my issues", "open ENG-12", "close ENG-12", "assign ENG-12 to me", "unassign ENG-12", "create a linear issue in ENG for ...".
// The text is split into words and matched word by word (case-insensitive), so there is no regex to backtrack, and the
// title is built from the original words: casing and punctuation stay. Every command starts with a fixed verb, so
// questions ("how do I create a linear issue") and code requests never match.
// It returns intent only. Apps then call the gateway: linear.list_my_issues, linear.get_issue, linear.create_issue, ...
// Writes (create, close, assign) still need the person's approval in the gateway; this parser never calls anything.
import { words } from './words.js';

const KEY = /^([a-z][a-z0-9]*-\d{1,7})[.,!?]*$/i;
const MAX_INPUT = 120;

// The team key or issue key in capitals, so "close utf-8" and "in the car" are not commands.
export function parseLinearCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > MAX_INPUT) return null;
  const w = words(raw);
  const l = w.map((x) => x.toLowerCase());
  const verb = l[0];

  if (l.length === 2 && l[0] === 'my' && l[1].replace(/[.,!?]+$/, '') === 'issues') return { cmd: 'my-issues' };

  if (['open', 'show', 'check', 'get', 'find'].includes(verb)) {
    let i = 1;
    if (l[i] === 'linear') i++;
    if (l[i] === 'issue') i++;
    const key = w.length === i + 1 ? w[i].match(KEY) : null;
    return key ? { cmd: 'get-issue', key: key[1].toUpperCase() } : null;
  }

  // These two change an issue, so the key must be written in capitals (ENG-12): "close utf-8" is not a command.
  const issueKey = (i) => {
    if (l[i] === 'linear') i++;
    if (l[i] === 'issue') i++;
    return { i, key: /^[A-Z][A-Z0-9]*-\d{1,7}$/.test(w[i] || '') ? w[i] : '' };
  };
  if (['close', 'complete', 'finish', 'resolve'].includes(verb)) {
    const { i, key } = issueKey(1);
    return key && w.length === i + 1 ? { cmd: 'close-issue', key } : null;
  }
  if (verb === 'unassign') {
    const { i, key } = issueKey(1);
    return key && w.length === i + 1 ? { cmd: 'assign-issue', key, to: '' } : null;
  }
  if (verb === 'assign') {
    const { i, key } = issueKey(1);
    if (!key || l[i + 1] !== 'to') return null;
    const to = w.slice(i + 2).join(' ').replace(/[.,!?]+$/, '').trim();
    return to && to.length <= 60 ? { cmd: 'assign-issue', key, to } : null;
  }

  if (['create', 'file', 'add'].includes(verb)) {
    let i = 1;
    if (l[i] === 'a') i++;
    if (l[i] !== 'linear' || l[i + 1] !== 'issue') return null;
    i += 2;
    // "in ENG": the team key, written in capitals, so "in the car" stays part of the title.
    let team = '';
    if (l[i] === 'in' && /^[A-Z][A-Z0-9]{1,9}$/.test(w[i + 1] || '')) { team = w[i + 1]; i += 2; }
    if (['for', 'about', 'titled'].includes(l[i])) i++;
    const title = w.slice(i).join(' ').trim();
    return title ? { cmd: 'create-issue', title, ...(team ? { team } : {}) } : null;
  }

  return null;
}
