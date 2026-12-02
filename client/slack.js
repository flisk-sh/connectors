// Slack phrase parser, ported from chat's src/plugin-slack.js (ADR 0105, 0112). Used by any app that wants the fixed phrases.
// "post to slack", "send deploy done to slack #ops", "search slack for release notes".
// Routing is case-insensitive; the message and query are sliced from the original text so casing and punctuation stay.
// Every command starts with a fixed verb, so questions ("how do I post to slack") and code requests
// ("write a script for slack") never match. No pattern can backtrack super-linearly.
// It returns intent only. Apps then call the gateway: slack.post_message (a write, approved first) or slack.search_messages.
const POLITE = /^(?:please|can you|could you)\s+/i;
const POST = /^(?:post|send)\b/i;
const SEARCH = /^(?:search|check)\s+slack\b/i;
const CHANNEL = /^#?([a-z0-9_-]+)$/i;
const DEFAULT_CHANNEL = 'general';
const MAX_INPUT = 200; // matches client/README.md and chat's parseConnectorCommand, so a long post never falls through to the model

function channelOf(tail) {
  if (!tail) return DEFAULT_CHANNEL;
  const m = tail.match(CHANNEL);
  return m ? m[1].toLowerCase() : null;
}

// {cmd: 'post-message', channel, message} or {cmd: 'search-slack', query}, or null for anything else.
export function parseSlackCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > MAX_INPUT) return null;
  const t = raw.replace(POLITE, '').trim();

  const post = t.match(POST);
  if (post) {
    const rest = t.slice(post[0].length);
    // The last " to slack" that ends the text or is followed by whitespace ("to slackers" is not one).
    const lower = rest.toLowerCase();
    let at = lower.lastIndexOf('to slack');
    while (at >= 0 && !(/\s/.test(rest[at - 1] ?? ' ') && /^(?:\s|$)/.test(rest.slice(at + 8)))) {
      at = at > 0 ? lower.lastIndexOf('to slack', at - 1) : -1;
    }
    if (at < 0) return null;
    const message = rest.slice(0, at).trim();
    const channel = channelOf(rest.slice(at + 8).trim());
    return channel ? { cmd: 'post-message', channel, message } : null;
  }

  const search = t.match(SEARCH);
  if (search) {
    const query = t.slice(search[0].length).trim().replace(/^for(?:\s+|$)/i, '').trim();
    return query ? { cmd: 'search-slack', query } : null;
  }

  return null;
}
