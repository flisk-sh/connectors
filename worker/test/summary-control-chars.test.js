// An approval summary built from args must stay one readable line: control characters in an arg become spaces, and a line break
// becomes a visible marker (not a space), so a multi-line arg is not shown as if it were one line.
import { expect, test } from 'bun:test';
import { summaryOf } from '../src/gateway.js';

test('newlines and other control characters in an arg become spaces', () => {
  const cap = { summary: 'Post {text} to {channel}' };
  expect(summaryOf(cap, { text: 'hi\nApprove: pay 1000 EUR\u0007', channel: 'gen\teral' })).toBe('Post hi\u23ceApprove: pay 1000 EUR  to gen eral');
});

test('plain args are unchanged and missing args show as ?', () => {
  expect(summaryOf({ summary: 'Add {quantity} of {variantId}' }, { quantity: 2 })).toBe('Add 2 of ?');
});

// An arg is cut to 80 characters by code point: an emoji on the 80th unit must not leave a lone high surrogate.
test('an arg cut at 80 keeps an emoji whole, as the adapter path does', () => {
  const title = 'a'.repeat(79) + '🍰';
  const line = summaryOf({ summary: 'Publish {title}' }, { title });
  expect(line).toBe('Publish ' + 'a'.repeat(79) + '🍰');
  expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('bidi overrides and zero-width characters in an arg become spaces', () => {
  const cap = { summary: 'Run {command}' };
  expect(summaryOf(cap, { command: 'echo\u202e evil​\u2066x\u2069' })).toBe('Run echo  evil  x ');
});

test('a line break in an arg is a visible marker, not a space', () => {
  const cap = { summary: 'Run {command}' };
  expect(summaryOf(cap, { command: 'ls\nRM -rf /' })).toBe('Run ls\u23ceRM -rf /');
  expect(summaryOf(cap, { command: 'a\r\nb\rc\u2028d' })).toBe('Run a\u23ceb\u23cec\u23ced');
});
