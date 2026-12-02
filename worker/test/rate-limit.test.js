// The fixed-window limiter (window reset, per-key isolation, pruning) and the env limit parsing.
import { describe, expect, test } from 'bun:test';
import { createLimiter, parseLimit } from '../src/rate-limit.js';

const MINUTE = 60_000;

describe('createLimiter', () => {
  test('a key is allowed up to its limit in a window, refused after, and the window resets', () => {
    let t = 10 * MINUTE + 5_000; // 5 s into a minute
    const lim = createLimiter({ now: () => t });
    expect(lim.check('k', 2)).toEqual({ ok: true, retryAfterSeconds: 0 });
    expect(lim.check('k', 2)).toEqual({ ok: true, retryAfterSeconds: 0 });
    const refused = lim.check('k', 2);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterSeconds).toBe(55); // the window ends 55 s from now
    expect(lim.check('k', 2).ok).toBe(false); // a refused check does not count, still refused
    t = 11 * MINUTE; // next window
    expect(lim.check('k', 2)).toEqual({ ok: true, retryAfterSeconds: 0 });
  });

  test('a refused key stays refused until its window ends, with retry-after at least 1 second', () => {
    let t = 0;
    const lim = createLimiter({ now: () => t });
    lim.check('k', 1);
    t = MINUTE - 1; // 1 ms before the window ends
    const refused = lim.check('k', 1);
    expect(refused).toEqual({ ok: false, retryAfterSeconds: 1 });
  });

  test('keys are isolated from each other', () => {
    const lim = createLimiter({ now: () => 0 });
    lim.check('ip:a', 1);
    expect(lim.check('ip:a', 1).ok).toBe(false);
    expect(lim.check('ip:b', 1).ok).toBe(true);
    expect(lim.check('app:chat', 1).ok).toBe(true);
  });

  test('expired windows are pruned on the next check, so the store holds only the current minute', () => {
    let t = 0;
    const store = new Map();
    const lim = createLimiter({ now: () => t, store });
    for (let i = 0; i < 50; i += 1) lim.check(`ip:${i}`, 5);
    expect(store.size).toBe(50);
    t = 2 * MINUTE;
    lim.check('ip:new', 5);
    expect([...store.keys()]).toEqual(['ip:new']);
  });

  test('the default clock is Date.now and the default store is a fresh Map', () => {
    const a = createLimiter();
    const b = createLimiter();
    a.check('k', 1);
    expect(a.check('k', 1).ok).toBe(false);
    expect(b.check('k', 1).ok).toBe(true);
  });
});

describe('parseLimit', () => {
  test('a whole number of at least 1 is used as it is', () => {
    expect(parseLimit('12', 30)).toBe(12);
    expect(parseLimit(' 7 ', 30)).toBe(7);
    expect(parseLimit('2.9', 30)).toBe(2);
    expect(parseLimit(5, 30)).toBe(5);
  });

  test('unset, empty, non-numeric, zero and negative values fall back to the default', () => {
    for (const v of [undefined, null, '', 'abc', '12px', '0', '-5', 'NaN', 'Infinity', '0.5']) {
      expect(parseLimit(v, 30)).toBe(30);
    }
  });
});
