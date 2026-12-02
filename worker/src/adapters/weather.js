// Weather (Open-Meteo: free, no key, no account). Ported from chat's src/weather.js and src/plugin-weather.js (ADR 0109).
// Actions: find_place (geocode a name) and forecast (a 7-day forecast at a point). Only data comes back, never Markdown.
// The voice heuristics of chat (asksWeather, placeGuesses, the language word list) are not here: the model picks the place.
// The fetch is the one the gateway passes in, so tests stub it. Redirects are never followed.

import { readCappedText } from '../http.js';

const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const PLACE_TTL = 24 * 60 * 60; // seconds; a place does not move
const FORECAST_TTL = 10 * 60; // seconds; the forecast changes slowly
const TIMEOUT_MS = 2500;
const MAX_CACHE = 500;
// The same cap the gateway puts on a generic HTTP answer: an upstream body over it is a 502, never read whole.
const MAX_BODY = 200_000;

// WMO weather codes (Open-Meteo). One copy: the union of chat's three former tables, with chat's English labels.
export const CODES = new Map([
  [0, 'clear sky'], [1, 'mostly clear'], [2, 'partly cloudy'], [3, 'overcast'],
  [45, 'fog'], [48, 'rime fog'],
  [51, 'light drizzle'], [53, 'moderate drizzle'], [55, 'dense drizzle'],
  [56, 'light freezing drizzle'], [57, 'dense freezing drizzle'],
  [61, 'light rain'], [63, 'rain'], [65, 'heavy rain'],
  [66, 'light freezing rain'], [67, 'heavy freezing rain'],
  [71, 'light snow'], [73, 'snow'], [75, 'heavy snow'], [77, 'snow grains'],
  [80, 'light rain showers'], [81, 'moderate rain showers'], [82, 'heavy rain showers'],
  [85, 'light snow showers'], [86, 'heavy snow showers'],
  [95, 'thunderstorm'], [96, 'thunderstorm with slight hail'],
  [97, 'heavy thunderstorm'], [99, 'thunderstorm with heavy hail'],
]);
export const sky = (code) => CODES.get(code) ?? 'unknown';

// Russian spellings of Ukrainian cities, mapped to the name Open-Meteo knows.
const ALIAS = [[/^киев/i, 'Київ'], [/^харьков/i, 'Харків'], [/^днепр/i, 'Дніпро'], [/^львов/i, 'Львів'], [/^одесс/i, 'Одеса']];

// In-memory answers per Worker isolate, with a time to live. Cleared by clearWeatherCache (tests).
const mem = new Map();
const now = () => Date.now();
// A failed upstream (network error, non-2xx, a body that is not a JSON object) is a 502, never a null: null means "no match".
const upstreamDown = () => Object.assign(new Error('the weather service did not answer'), { status: 502 });
async function cachedJson(url, fetchImpl, ttl) {
  const hit = mem.get(url);
  if (hit && now() - hit.at < ttl * 1000) return hit.v;
  let v;
  try {
    const r = await fetchImpl(url, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r || !r.ok) throw upstreamDown();
    const text = await readCappedText(r, MAX_BODY);
    if (text === null) throw upstreamDown();
    v = JSON.parse(text);
  } catch {
    throw upstreamDown();
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw upstreamDown();
  if (mem.size > MAX_CACHE) mem.clear();
  mem.set(url, { at: now(), v });
  return v;
}
export const clearWeatherCache = () => mem.clear();

const badInput = (message) => Object.assign(new Error(message), { status: 400 });
// No lone surrogates: such a string cannot be put in a URL.
const wellFormed = (s) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// A number, or a string that holds one. Anything else (null, '', [], true, objects) is null: Number() would read it as 0 or 1.
const numArg = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

// The base URLs may be overridden by platform env for staging (only https, never a secret).
function base(env, key, fallback) {
  const v = env && typeof env[key] === 'string' ? env[key] : '';
  return /^https:\/\/[^\s]+$/.test(v) ? v.replace(/\/+$/, '') : fallback;
}

// Place names and countries are upstream text the model reads: control, bidi override, zero-width and BOM characters become
// spaces (the same set as gateway.js UNSAFE_SUMMARY_CHARS), then the value is cut by code point.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;
const cleanText = (value, max) => Array.from(String(value || '').replace(UNSAFE_TEXT, ' ')).slice(0, max).join('');

export async function findPlace(args, { fetch: fetchImpl, env }) {
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  if (!name || name.length > 120) throw badInput('name must be 1 to 120 characters');
  if (!wellFormed(name)) throw badInput('name is not valid text');
  // Only a number or a numeric string counts: Number(true) is 1 and Number([]) is 0, so those would be read as a value nobody sent.
  const minPop = args.minPopulation === undefined || args.minPopulation === null ? 0 : numArg(args.minPopulation);
  if (minPop === null || minPop < 0) throw badInput('minPopulation must be a number, 0 or more');

  const cyr = /\p{Script=Cyrillic}/u.test(name);
  const lang = cyr ? 'uk' : 'en';
  const word = (ALIAS.find(([re]) => re.test(name)) || [])[1] || name;
  // "Львові" is not in any list, but its start is: ask for the word and for the word shortened, all at once.
  // Shortening is only for Cyrillic (Ukrainian inflections). A Latin name is asked as typed: a shortened one finds another real place
  // (Parisqqq is Paris, Atlantis-xyz is Atlantis Island).
  // Shortening is by code point, never by UTF-16 unit: a cut inside a surrogate pair is a lone surrogate, which encodeURIComponent refuses.
  const cps = Array.from(word);
  const cut = (k) => cps.slice(0, cps.length - k).join('');
  // The full name is always asked as typed, whatever its length; only the shortened prefixes must reach the minimum (3 Cyrillic letters).
  const minPrefix = 3;
  const tries = cyr
    ? [word, cut(1), cut(2), cut(3)].filter((n, i) => wellFormed(n) && (i === 0 || Array.from(n).length >= minPrefix))
    : [word];
  const geocode = base(env, 'GEOCODING_URL', GEOCODE);
  const settled = await Promise.allSettled(
    tries.map((n) => cachedJson(`${geocode}?name=${encodeURIComponent(n)}&count=10&language=${lang}`, fetchImpl, PLACE_TTL)),
  );
  const failed = settled.some((s) => s.status === 'rejected');
  const found = settled
    .filter((s) => s.status === 'fulfilled')
    .flatMap((s) => (Array.isArray(s.value.results) ? s.value.results : []));
  // The biggest place wins: a city, not a village that happens to start the same way.
  found.sort((a, b) => (num(b.population) || 0) - (num(a.population) || 0));
  // A place with no population is accepted only when its name is the one typed (any case): a loose match with no size is not a place.
  const typedName = (s) => String(s || '').toLowerCase();
  const exact = (r) => typedName(r.name) === typedName(name) || typedName(r.name) === typedName(word);
  const best = found.find(
    (r) => num(r.latitude) !== null && num(r.longitude) !== null && (num(r.population) !== null || exact(r)),
  );
  // No usable answer while a spelling failed: the failed one may have had the place, so this is an outage, not "no match".
  if (!best && failed) throw upstreamDown();
  if (!best || (num(best.population) || 0) < minPop) return null;
  return {
    name: cleanText(best.name, 120),
    country: cleanText(best.country, 60),
    // The region (admin1) tells two places of one name apart ("Bled, Municipality of Bled, Slovenia"). Chat showed it before the port.
    admin1: String(best.admin1 || ''),
    latitude: best.latitude,
    longitude: best.longitude,
    population: num(best.population),
  };
}

export async function forecast(args, { fetch: fetchImpl, env }) {
  const lat = numArg(args.latitude);
  const lon = numArg(args.longitude);
  if (lat === null || lat < -90 || lat > 90) throw badInput('latitude must be between -90 and 90');
  if (lon === null || lon < -180 || lon > 180) throw badInput('longitude must be between -180 and 180');
  // An omitted or null units takes the documented default (c), like the gateway's withDefaults does for HTTP capabilities.
  // Only a string counts: String(['f']) is 'f', so an array would otherwise pass as fahrenheit.
  const units = args.units === undefined || args.units === null ? 'c' : args.units;
  if (typeof units !== 'string' || (units !== 'c' && units !== 'f')) throw badInput('units must be c or f');
  // An omitted or null days takes the default 7, like units. A number outside 1 to 7 is clamped (0 gives 1, 99 gives 7).
  const days = args.days === undefined || args.days === null ? 7 : numArg(args.days);
  if (days === null) throw badInput('days must be a number from 1 to 7');
  const n = Math.min(7, Math.max(1, Math.round(days)));
  const f = units === 'f';

  // Coordinates are rounded to two decimals (about 1 km): the forecast does not need more.
  const params = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code',
    timezone: 'auto',
    forecast_days: String(n),
    temperature_unit: f ? 'fahrenheit' : 'celsius',
  });
  const j = await cachedJson(`${base(env, 'WEATHER_URL', FORECAST)}?${params}`, fetchImpl, FORECAST_TTL);
  const c = j && j.current;
  const d = j && j.daily;
  const arrays = d && ['time', 'temperature_2m_min', 'temperature_2m_max', 'precipitation_probability_max', 'weather_code'].every((k) => Array.isArray(d[k]));
  if (!c || !arrays) throw Object.assign(new Error('the weather service did not answer'), { status: 502 });

  return {
    units,
    now: {
      temp: num(c.temperature_2m),
      feelsLike: num(c.apparent_temperature),
      sky: sky(c.weather_code),
      windKmh: num(c.wind_speed_10m),
    },
    days: d.time.slice(0, n).map((date, i) => ({
      date,
      min: num(d.temperature_2m_min[i]),
      max: num(d.temperature_2m_max[i]),
      rainPct: num(d.precipitation_probability_max[i]),
      sky: sky(d.weather_code[i]),
    })),
  };
}

// The gateway calls this. action is the catalog id; anything else is refused.
export async function call({ action, args, env, fetch: fetchImpl }) {
  const input = args && typeof args === 'object' ? args : {};
  const ctx = { fetch: fetchImpl, env: env || {} };
  if (action === 'find_place') return findPlace(input, ctx);
  if (action === 'forecast') return forecast(input, ctx);
  throw badInput(`unknown weather action: ${action}`);
}
