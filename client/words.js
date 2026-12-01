// Shared word splitting for the phrase parsers. Ported from chat's plugin parsers (plugin-weather.js).
// A leading polite phrase ("please", "can you", "could you", "tell me") is dropped, repeatedly, so
// "please could you tell me weather in Bled" reads the same as "weather in Bled".

export const POLITE = [['please'], ['can', 'you'], ['could', 'you'], ['tell', 'me']];

// Splits on whitespace and removes leading polite phrases. Returns the remaining words (original casing).
export function words(raw) {
  let w = String(raw ?? '').trim().split(/\s+/);
  for (let again = true; again; ) {
    again = false;
    for (const p of POLITE) {
      if (p.every((x, i) => (w[i] || '').toLowerCase() === x) && w.length > p.length) {
        w = w.slice(p.length);
        again = true;
      }
    }
  }
  return w;
}
