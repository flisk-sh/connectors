// Maps phrases and shaping (maps.flisk.si). Ported from chat's src/plugin-maps.js (parseMapsCommand), src/connectors.js
// (the route-step thinning in runMaps) and src/widgets.js (dayoutClean). Nothing here calls the network: an app sends the
// result to the gateway (maps.find_place, maps.directions, maps.day_out) and draws the answer in its own markup.
// Apps call the gateway's maps actions with what these return.
import { words } from './words.js';

// Drops trailing . , ! ? with a loop, not a regex, so a long run of them cannot cost super-linear time.
const trimEnd = (s) => {
  let e = s.length;
  while (e > 0 && '.,!?'.includes(s[e - 1])) e--;
  return s.slice(0, e);
};

const PROFILES = [[['by', 'car'], 'car'], [['driving'], 'car'], [['by', 'bike'], 'bike'], [['by', 'bicycle'], 'bike'], [['cycling'], 'bike'], [['by', 'foot'], 'foot'], [['on', 'foot'], 'foot'], [['walking'], 'foot']];

// The day-out interests the gateway accepts (maps.day_out, input.want).
export const INTERESTS = ['rides', 'swimming', 'animals', 'museum', 'skating', 'christmas', 'fairytales', 'playground', 'bowling', 'active', 'sights'];

// "directions from A to B [by bike]", "find place X", "show X on the map".
// {cmd: 'directions', from, to, profile} | {cmd: 'find-place', query} | null. Questions and code requests never match:
// every command starts with a fixed word.
export function parseMapsCommand(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 200) return null;
  const w = words(raw);
  const l = w.map((x) => trimEnd(x.toLowerCase()));

  if (['directions', 'route', 'navigate'].includes(l[0]) && l[1] === 'from') {
    const j = l.indexOf('to', 2);
    if (j < 3) return null;
    let end = w.length;
    let profile = 'car';
    for (const [tail, p] of PROFILES) {
      if (end - tail.length > j + 1 && tail.every((x, k) => l[end - tail.length + k] === x)) {
        profile = p;
        end -= tail.length;
        break;
      }
    }
    const from = w.slice(2, j).join(' ').trim();
    const to = trimEnd(w.slice(j + 1, end).join(' ').trim());
    return from && to ? { cmd: 'directions', from, to, profile } : null;
  }

  if (l[0] === 'find' && (l[1] === 'place' || (l[1] === 'a' && l[2] === 'place'))) {
    const query = w.slice(l[1] === 'place' ? 2 : 3).join(' ').trim();
    return query ? { cmd: 'find-place', query } : null;
  }

  // "show X on the map", "find X on the map"
  const n = l.length;
  if (['show', 'find'].includes(l[0]) && n >= 5 && l[n - 3] === 'on' && l[n - 2] === 'the' && l[n - 1] === 'map') {
    const query = w.slice(1, n - 3).join(' ').trim();
    return query ? { cmd: 'find-place', query } : null;
  }

  return null;
}

// The directions answer (the maps.directions result) with the long routes thinned: the first step, the last and every
// leg of a kilometre or more (the roads that carry the trip) are kept. A route of 12 steps or fewer keeps all but the
// "leave the roundabout" steps. More than 12 keeps the first 8, a '…' gap and the last 3.
// Returns {summary, steps, total, truncated, mapUrl}. steps are strings; '…' marks a gap. Bullets and the "N steps in
// all" line are the app's to draw.
export function formatDirections(d) {
  const all = Array.isArray(d && d.steps) ? d.steps : [];
  let steps = all
    .filter((s, i) => i === 0 || i === all.length - 1 || s.meters >= 1000 || (all.length <= 12 && !/^Leave the roundabout/.test(s.text)))
    .map((s) => s.text);
  if (steps.length > 12) steps = [...steps.slice(0, 8), '…', ...steps.slice(-3)];
  return {
    summary: String((d && d.summary) || ''),
    steps,
    total: all.length,
    truncated: steps.length < all.length,
    mapUrl: (d && d.mapUrl) || '',
  };
}

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// A whole number, or a string of digits such as '3' (what a form field or a model sends). Anything else is NaN.
const toInt = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) return Number(v);
  return NaN;
};

// A list, or comma separated text ('3,7' or 'swimming,sights'), as an array. Other values are an empty list.
const listOf = (v) => (typeof v === 'string' ? v.split(',') : Array.isArray(v) ? v : []);

// The model's day-out input made safe for maps.day_out. A date in the past or more than 60 days ahead is a guess, so
// today is used instead; out-of-range numbers fall back to the defaults; unknown interests are dropped. kids and want
// may be lists or comma separated text, and numbers may be numeric strings; indoor is true or 'true'.
// Returns null when there is no place to search near.
export function dayoutClean(i) {
  const near = String(i.near ?? '').trim().slice(0, 100);
  if (!near) return null;
  const day = isDate(i.date) ? String(i.date) : '';
  const ahead = day ? (Date.parse(day) - Date.parse(new Date().toISOString().slice(0, 10))) / 864e5 : NaN;
  const date = ahead >= 0 && ahead <= 60 ? day : '';
  const adults = toInt(i.adults);
  const kids = listOf(i.kids).map(toInt).filter((k) => Number.isInteger(k) && k >= 0 && k <= 17).slice(0, 12);
  const kmIn = toInt(i.km);
  const km = [5, 10, 25, 50, 100].includes(kmIn) ? kmIn : 25;
  const want = listOf(i.want).map((w) => String(w).trim().toLowerCase()).filter((w) => INTERESTS.includes(w));
  return {
    near,
    date,
    adults: Number.isInteger(adults) && adults >= 0 && adults <= 20 ? adults : 2,
    kids,
    km,
    want,
    indoor: i.indoor === true || i.indoor === 'true',
  };
}
