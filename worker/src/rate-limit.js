// A fixed-window rate limiter. Pure: no Cloudflare binding, no I/O. The clock and the store are passed in, so tests
// can drive time and inspect the store.
//
// Windows are one minute long and aligned to the clock (window start = now rounded down to a minute). A key's
// count resets when its window ends. A check first prunes every entry whose window has ended, so the store holds
// only the keys seen in the current minute and cannot grow without bound.
//
// The state lives in one Map per isolate: a limit counts only the calls that reach this isolate. A Cloudflare
// rate-limiting rule in front of the Worker is the production backstop.

const WINDOW_MS = 60_000;

// {ok: true} while the key is under its limit for this window; {ok: false, retryAfterSeconds} once it is at the limit.
// A refused check does not count, so retryAfterSeconds is the time until the window resets.
export function createLimiter({ now = Date.now, store = new Map() } = {}) {
  return {
    check(key, limitPerMinute) {
      const t = now();
      const windowStart = Math.floor(t / WINDOW_MS) * WINDOW_MS;
      for (const [k, entry] of store) {
        if (entry.windowStart !== windowStart) store.delete(k);
      }
      let entry = store.get(key);
      if (!entry) {
        entry = { windowStart, count: 0 };
        store.set(key, entry);
      }
      if (entry.count >= limitPerMinute) {
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((windowStart + WINDOW_MS - t) / 1000)) };
      }
      entry.count += 1;
      return { ok: true, retryAfterSeconds: 0 };
    },
  };
}

// A limit from an env value: a whole number of at least 1, else the fallback (unset, empty, non-numeric, 0 or negative).
export function parseLimit(value, fallback) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}
