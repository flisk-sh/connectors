// Widget input checks and card text (ADR 0112). Ported from chat's src/widgets.js: the clean() step of each widget and
// the pure parts of run() (the weather summary the model reads, and the services card from `flisk status --json`).
// The model only sends data (JSON), never HTML or script. Pure: no network, no computer, no state. Apps send the
// cleaned input to the connector action that does the work (weather, web-search.read, maps.day_out, citable.check).
// Chart has no connector: it only checks model data and the card draws it.
import { dayoutClean } from './maps.js';

const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// An http(s) address up to 300 characters, or ''.
const httpUrl = (v) => {
  try {
    const u = new URL(str(v, 300));
    return /^https?:$/.test(u.protocol) ? u.href : '';
  } catch {
    return '';
  }
};

// web: { url } for a public page or feed. The address itself is checked by the connector (web-search.read).
export function cleanWeb(i) {
  const url = str(i?.url, 500);
  return url ? { url } : null;
}

// weather: { place, units } with units "f" for Fahrenheit, anything else Celsius.
export function cleanWeather(i) {
  const place = str(i?.place, 80);
  return place ? { place, units: i.units === 'f' ? 'f' : 'c' } : null;
}

// chart: { type, title, unit, source, labels, series }. Two to 60 labels, one to six series, each series the same length
// as the labels and not all empty. Anything else is null, and the model is told to try again.
export function cleanChart(i) {
  const type = i?.type === 'bar' ? 'bar' : i?.type === 'area' ? 'area' : 'line';
  const labels = Array.isArray(i?.labels) ? i.labels.slice(0, 60).map((l) => str(l, 24)) : [];
  const series = (Array.isArray(i?.series) ? i.series : []).slice(0, 6).map((s) => ({ name: str(s?.name, 40), values: Array.isArray(s?.values) ? s.values.slice(0, 60).map(num) : [] }));
  if (labels.length < 2 || !series.length || series.some((s) => s.values.length !== labels.length || s.values.every((v) => v === null))) return null;
  return { type, title: str(i.title, 80), unit: str(i.unit, 12), source: str(i.source, 120), labels, series };
}

// services: no input. The services card is read from the computer (see servicesCard).
export const cleanServices = () => ({});

// grow: the last step after a build. The model writes the words; the Citable check is the connector's (citable.check).
// Every email is only a draft: nothing is sent to anyone.
export function cleanGrow(i) {
  const url = httpUrl(i?.url);
  const product = str(i?.product, 160);
  const buyers = str(i?.buyers, 400);
  const pitch = str(i?.pitch, 200);
  const places = (Array.isArray(i?.places) ? i.places : []).slice(0, 10)
    .map((p) => ({ name: str(p?.name, 60), why: str(p?.why, 160), url: httpUrl(p?.url) }))
    .filter((p) => p.name);
  const emails = (Array.isArray(i?.emails) ? i.emails : []).slice(0, 10)
    .map((e) => ({ to: str(e?.to, 80), subject: str(e?.subject, 120), body: String(e?.body ?? '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 1500) }))
    .filter((e) => e.subject && e.body);
  if (!url || !buyers || !places.length || !emails.length) return null;
  return { url, product, buyers, pitch, places, emails };
}

// dayout: the same rules as maps.js dayoutClean (date within 60 days of today, adults 0 to 20, kids 0 to 17, km 5 to 100).
export const cleanDayout = dayoutClean;

// The weather card's text for the model. Every day's numbers are in it, so the model copies them and does not make them up.
// data: { place, unit, now: { temp, sky }, days: [{ date, sky, high, low, rain }] }.
export function weatherSummary(data) {
  const d0 = data.days[0];
  const dayLines = data.days.map((d) => `${d.date}: ${d.sky}, high ${d.high}${data.unit}, low ${d.low}${data.unit}, rain ${d.rain}%`).join('; ');
  return `Weather card shown for ${data.place}: now ${data.now.temp}${data.unit} and ${data.now.sky.toLowerCase()}, today ${d0.low} to ${d0.high}${data.unit}, rain chance ${d0.rain}%. Next 7 days (use only these numbers): ${dayLines}.`;
}

// The services card from the text of `flisk status --json` on the computer. Returns {data, summary} or {error}.
export function servicesCard(stdout) {
  let j;
  try {
    j = JSON.parse(String(stdout ?? ''));
  } catch {
    return { error: 'there is no running Flisk project on this computer yet (run flisk up first)' };
  }
  const d = j?.data || j;
  const native = d?.runtime === 'native';
  const list = (Array.isArray(d?.resources) ? d.resources : []).slice(0, 30).map((x) => ({
    name: str(x.name, 40), type: str(x.type, 24), stack: str(x.stack, 24),
    status: str(x.status || x.state || (d?.tilt?.readiness?.ready ? 'ready' : 'starting'), 24),
    port: num(x.port) ?? num(Array.isArray(x.ports) ? x.ports[0] : null),
  })).filter((x) => x.name);
  if (!list.length) return { error: 'flisk status shows no services' };
  return {
    data: { runtime: native ? 'local processes' : 'containers', ready: !!d?.tilt?.readiness?.ready, services: list },
    summary: `Services card shown: ${list.map((x) => `${x.name} (${x.status})`).join(', ')}.`,
  };
}

// The widget registry's clean step, by kind. An unknown kind or bad input is { error }: the model is told and tries again.
const CLEAN = { web: cleanWeb, weather: cleanWeather, chart: cleanChart, services: cleanServices, dayout: cleanDayout, grow: cleanGrow };
export const WIDGET_KINDS = Object.keys(CLEAN);
export function cleanWidget(raw) {
  const kind = raw?.kind;
  if (!Object.prototype.hasOwnProperty.call(CLEAN, kind)) return { error: `there is no widget called "${str(kind, 30)}". Use one of: ${WIDGET_KINDS.join(', ')}` };
  const input = CLEAN[kind](raw);
  if (!input) return { error: `the ${kind} widget needs different data` };
  return { kind, input };
}
