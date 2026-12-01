// Weather phrase parser (Open-Meteo, no key): "what's the weather in Bled", "weather in Bled",
// "weather for Bled", "forecast for Bled". Matched word by word, case-insensitive; the place keeps the casing
// it was typed with. Every command starts with a fixed phrase, so a question about the weather API or a request
// to build a weather app never matches, and there is no regex to backtrack.
// Apps call the gateway's weather.find_place and weather.forecast with the place this returns.
import { words } from './words.js';

// Drops trailing . , ! ? with a loop, not a regex, so a long run of them cannot cost super-linear time.
const trimEnd = (s) => {
  let e = s.length;
  while (e > 0 && '.,!?'.includes(s[e - 1])) e--;
  return s.slice(0, e);
};

// {cmd: 'forecast', place} for a weather command, or null for anything else.
export function parseWeatherCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 200) return null;
  const w = words(raw);
  const l = w.map((x) => x.toLowerCase().replace(/’/g, "'"));
  let i = 0;
  if ((l[0] === "what's" || l[0] === 'whats') && l[1] === 'the' && (l[2] === 'weather' || l[2] === 'forecast')) i = 3;
  else if (l[0] === 'what' && l[1] === 'is' && l[2] === 'the' && (l[3] === 'weather' || l[3] === 'forecast')) i = 4;
  else if (l[0] === 'weather' || l[0] === 'forecast') i = 1;
  else return null;
  if (l[i] === 'in' || l[i] === 'for' || l[i] === 'at') i++;
  else return null; // "what's the weather like" or "weather app" is not a place
  const place = trimEnd(w.slice(i).join(' ').trim()).trim();
  return place ? { cmd: 'forecast', place } : null;
}
