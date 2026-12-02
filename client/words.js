// Shared word splitting for the phrase parsers. Ported from chat's plugin parsers (plugin-weather.js).
// A leading polite phrase ("please", "can you", "could you", "tell me") is dropped, repeatedly, so
// "please could you tell me weather in Bled" reads the same as "weather in Bled". Trailing . , ! ?
// on a polite word ("please, open drive") does not stop it matching.

export const POLITE = [['please'], ['can', 'you'], ['could', 'you'], ['tell', 'me']];

// A word as it compares to a POLITE entry: lower case, with trailing . , ! ? removed. Loops, not a regex.
const politeWord = (s) => {
  let e = s.length;
  while (e > 0 && '.,!?'.includes(s[e - 1])) e--;
  return s.slice(0, e).toLowerCase();
};

// Splits on whitespace and removes leading polite phrases. Returns the remaining words (original casing).
export function words(raw) {
  let w = String(raw ?? '').trim().split(/\s+/);
  for (let again = true; again; ) {
    again = false;
    for (const p of POLITE) {
      if (p.every((x, i) => politeWord(w[i] || '') === x) && w.length > p.length) {
        w = w.slice(p.length);
        again = true;
      }
    }
  }
  return w;
}
