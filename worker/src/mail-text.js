// Turns a raw mail into the three things we keep: sender, subject and plain text (ADR 0147). Nothing in a mail is ever run,
// opened or fetched. HTML becomes text; a link becomes "text (address)" and stays text.
import PostalMime from 'postal-mime';
import { MAX_LINK_CHARS, MAX_SENDER_CHARS, MAX_SUBJECT_CHARS, MAX_TEXT_CHARS, MIME_LIMITS } from './mailbox-limits.js';
import { UNSAFE_SUMMARY_CHARS } from './unsafe-chars.js';

// Controls, zero-width and bidi characters, except new line and tab.
const UNSAFE_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const SKIPPED = new Set(['script', 'style', 'title', 'template']);
const BREAKS = new Set(['br', 'p', 'div', 'tr', 'li', 'ul', 'ol', 'table', 'blockquote', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const cut = (s, max) => {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  return /[\ud800-\udbff]$/.test(head) ? head.slice(0, -1) : head;
};

// One line: a line break in a subject must never start a new header or a new line of a prompt.
export const oneLine = (s, max) => cut(String(s ?? '').replace(UNSAFE_SUMMARY_CHARS, ' ').replace(/ {2,}/g, ' ').trim(), max);

const entities = (s) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? all;
  const code = e[1].toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
});

const hrefOf = (tag) => {
  const m = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  const url = entities(m ? (m[1] ?? m[2] ?? m[3]) : '').replace(/[\s\u0000-\u001f\u007f-\u009f]/g, '');
  return /^https?:\/\//i.test(url) ? cut(url, MAX_LINK_CHARS) : null;
};

// One pass over the text, no nested patterns: a mail made of "<" and "<!--" cannot make it slow.
export function htmlToText(html) {
  const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only, so every position stays the same
  const out = [];
  let href = null;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out.push(entities(html.slice(i))); break; }
    out.push(entities(html.slice(i, lt)));
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const name = /^(\/?)([a-z][a-z0-9]*)/.exec(lower.slice(lt + 1, lt + 20));
    if (!name) { out.push('<'); i = lt + 1; continue; }
    const gt = html.indexOf('>', lt + 1);
    // No ">" anywhere after this: the rest is text. Looking again for each later "<" would be slow.
    if (gt < 0) { out.push(entities(html.slice(lt))); break; }
    const tag = html.slice(lt + 1, gt);
    i = gt + 1;
    if (!name[1] && SKIPPED.has(name[2])) {
      const close = lower.indexOf(`</${name[2]}`, i);
      const end = close < 0 ? -1 : html.indexOf('>', close);
      i = end < 0 ? html.length : end + 1;
    } else if (name[2] === 'a') {
      if (!name[1]) href = hrefOf(tag);
      else if (href) { out.push(` (${href})`); href = null; }
    } else if (BREAKS.has(name[2])) out.push('\n');
  }
  return out.join('');
}

// Plain text safe to keep: line ends are \n, no hidden characters, tidy blank space.
export const cleanText = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(UNSAFE_TEXT, '')
  .split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();

const sender = (from) => (from?.address ? (from.name ? `${from.name} <${from.address}>` : from.address) : '');

/** {sender, subject, text, cut}. Attachments are never read out. Throws when the mail cannot be parsed. */
export async function parseMail(bytes, envelopeFrom = '') {
  const mail = await PostalMime.parse(bytes, { ...MIME_LIMITS, attachmentEncoding: 'base64' });
  const text = cleanText(mail.text ?? (mail.html ? htmlToText(mail.html) : ''));
  return {
    sender: oneLine(sender(mail.from) || envelopeFrom, MAX_SENDER_CHARS),
    subject: oneLine(mail.subject, MAX_SUBJECT_CHARS),
    text: cut(text, MAX_TEXT_CHARS),
    cut: text.length > MAX_TEXT_CHARS,
  };
}
