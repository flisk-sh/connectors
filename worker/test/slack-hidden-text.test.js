// A post_message text with invisible or direction-changing characters is refused 400 before any row is parked, so the approver
// never reads a line that differs from what Slack receives (ADR 0005). The approval line and the gateway summary both refuse them.
import { describe, expect, test } from 'bun:test';
import { approvalSummary, call } from '../src/adapters/slack.js';
import { summaryOf } from '../src/gateway.js';

const env = { SLACK_ENABLED: 'true' };
const token = 'xoxp-user-token';
const ok = (body) => new Response(JSON.stringify({ ok: true, ...body }), { status: 200, headers: { 'content-type': 'application/json' } });

const cp = (...codes) => String.fromCodePoint(...codes);
const TAGS = cp(0xe0049, 0xe0067, 0xe006e, 0xe006f, 0xe0072, 0xe0065);

// Each hidden text: a visible base with one invisible or direction-changing character (or sequence) inside.
const HIDDEN = {
  'tag characters (U+E0049..)': `Lunch at noon${TAGS}`,
  'VS16 after ASCII': `ok${cp(0xfe0f)}`,
  'soft hyphen': `Lu${cp(0xad)}nch`,
  'zero-width space': `Lu${cp(0x200b)}nch`,
  'RLO bidi override': `Pay${cp(0x202e)} now`,
  'word joiner': `Lu${cp(0x2060)}nch`,
  'NUL control': `Lunch${cp(0)}now`,
  'ALM U+061C': `Lu${cp(0x61c)}nch`,
  'Mongolian vowel separator U+180E': `Lu${cp(0x180e)}nch`,
  'isolate U+2067': `Lu${cp(0x2067)}nch`,
  'BOM U+FEFF': `Lu${cp(0xfeff)}nch`,
  'interlinear annotation U+FFF9': `Lu${cp(0xfff9)}nch`,
  'C1 control U+0085': `Lu${cp(0x85)}nch`,
};

// Allowed: plain text, tab and newline, emoji with ZWJ or VS16, and the black-flag tag sequence.
const ALLOWED = {
  'plain text': 'Lunch at noon',
  'tab and newline': 'a\tb\nc',
  'emoji with VS16 after a non-ASCII base': cp(0x2764, 0xfe0f),
  'ZWJ family emoji': cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467),
  'black-flag tag sequence': cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f),
};

describe('post_message refuses hidden text at approval time', () => {
  for (const [name, text] of Object.entries(HIDDEN)) {
    test(`approvalSummary refuses ${name} with 400`, () => {
      const err = (() => {
        try {
          approvalSummary('post_message', { channel: '#ops', text });
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(err).toMatchObject({ status: 400 });
    });

    test(`call refuses ${name} with 400 and makes no Slack request`, async () => {
      const calls = [];
      const fetch = async (url) => {
        calls.push(String(url));
        return ok({ channels: [{ id: 'C0123456789', name: 'ops' }] });
      };
      const err = await call({ action: 'post_message', args: { channel: '#ops', text }, env, fetch, token }).catch((e) => e);
      expect(err).toMatchObject({ status: 400 });
      expect(calls.length).toBe(0);
    });
  }

  test('the tag-character example from the bug is refused, not shown as a line', () => {
    expect(() => approvalSummary('post_message', { channel: '#ops', text: `Lunch at noon${TAGS}` })).toThrow();
  });
});

describe('post_message keeps the allowed characters', () => {
  for (const [name, text] of Object.entries(ALLOWED)) {
    test(`approvalSummary accepts ${name}`, () => {
      expect(approvalSummary('post_message', { channel: '#ops', text })).toContain('Post to #ops in Slack as you:');
    });
  }
});

describe('the gateway summary replaces every hidden character with a space', () => {
  const cap = { summary: 'Post to {channel}: {text}' };
  test('tag characters, VS16 after ASCII, soft hyphen and RLO are shown as spaces', () => {
    const line = summaryOf(cap, { channel: '#ops', text: `Lunch${TAGS}` });
    expect(line).not.toMatch(/[\u{e0000}-\u{e007f}]/u);
    expect(summaryOf(cap, { channel: '#ops', text: `ok${cp(0xfe0f)}` })).not.toMatch(/️/);
    expect(summaryOf(cap, { channel: '#ops', text: `Lu${cp(0xad)}nch` })).not.toMatch(/­/);
    expect(summaryOf(cap, { channel: '#ops', text: `Pay${cp(0x202e)}` })).not.toMatch(/\u202e/);
  });
  test('U+200B, U+202E and U+2060 are shown as spaces', () => {
    expect(summaryOf(cap, { channel: '#ops', text: `a${cp(0x200b)}b${cp(0x202e)}c${cp(0x2060)}d` })).toBe('Post to #ops: a b c d');
  });
});
