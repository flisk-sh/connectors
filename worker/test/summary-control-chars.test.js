// An approval summary built from args must stay one readable line: control characters in an arg become spaces.
import { expect, test } from 'bun:test';
import { summaryOf } from '../src/gateway.js';

test('newlines and other control characters in an arg become spaces', () => {
  const cap = { summary: 'Post {text} to {channel}' };
  expect(summaryOf(cap, { text: 'hi\nApprove: pay 1000 EUR\u0007', channel: 'gen\teral' })).toBe('Post hi Approve: pay 1000 EUR  to gen eral');
});

test('plain args are unchanged and missing args show as ?', () => {
  expect(summaryOf({ summary: 'Add {quantity} of {variantId}' }, { quantity: 2 })).toBe('Add 2 of ?');
});

test('bidi overrides and zero-width characters in an arg become spaces', () => {
  const cap = { summary: 'Run {command}' };
  expect(summaryOf(cap, { command: 'echo‮ evil​⁦x⁩' })).toBe('Run echo  evil  x ');
});
