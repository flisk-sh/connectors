import { describe, expect, it } from 'bun:test';
import { cleanChart, cleanDayout, cleanGrow, cleanWeb, cleanWeather, cleanWidget, servicesCard, weatherSummary } from './widgets.js';

const day = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

describe('cleanWeb', () => {
  it('keeps the address as typed, and refuses an empty one', () => {
    expect(cleanWeb({ url: 'https://feeds.bbci.co.uk/news/rss.xml' })).toEqual({ url: 'https://feeds.bbci.co.uk/news/rss.xml' });
    expect(cleanWeb({ url: '   ' })).toBeNull();
    expect(cleanWeb({})).toBeNull();
  });
});

describe('cleanWeather', () => {
  it('defaults to Celsius and accepts Fahrenheit', () => {
    expect(cleanWeather({ place: 'Bled' })).toEqual({ place: 'Bled', units: 'c' });
    expect(cleanWeather({ place: 'Bled', units: 'f' })).toEqual({ place: 'Bled', units: 'f' });
    expect(cleanWeather({ place: 'Bled', units: 'kelvin' })).toEqual({ place: 'Bled', units: 'c' });
    expect(cleanWeather({ place: '' })).toBeNull();
  });
});

describe('cleanChart', () => {
  const good = { type: 'bar', title: 'Visits', unit: 'people', source: 'Analytics', labels: ['Mon', 'Tue'], series: [{ name: 'Web', values: [1, 2] }] };
  it('accepts a bar chart and keeps the shape', () => {
    expect(cleanChart(good)).toEqual(good);
  });
  it('an unknown type becomes a line chart', () => {
    expect(cleanChart({ ...good, type: 'pie' }).type).toBe('line');
  });
  it('refuses too few labels, no series, or a series of the wrong length', () => {
    expect(cleanChart({ ...good, labels: ['Mon'] })).toBeNull();
    expect(cleanChart({ ...good, series: [] })).toBeNull();
    expect(cleanChart({ ...good, series: [{ name: 'x', values: [1] }] })).toBeNull();
    expect(cleanChart({ ...good, series: [{ name: 'x', values: [null, null] }] })).toBeNull();
  });
  it('caps labels at 60 and series at 6, and turns non-numbers into null', () => {
    const many = Array.from({ length: 70 }, (_, i) => `L${i}`);
    const values = Array.from({ length: 70 }, (_, i) => i);
    const out = cleanChart({ labels: many, series: [{ name: 's', values }] });
    expect(out.labels.length).toBe(60);
    expect(out.series[0].values.length).toBe(60);
    const sixes = cleanChart({ labels: ['a', 'b'], series: Array.from({ length: 9 }, () => ({ name: 'n', values: [1, 'x'] })) });
    expect(sixes.series.length).toBe(6);
    expect(sixes.series[0].values).toEqual([1, null]);
  });
});

describe('cleanGrow', () => {
  const good = {
    url: 'https://example.com/shop', product: 'Soap', buyers: 'Small hotels that want local soap.', pitch: 'Free sample?',
    places: [{ name: 'Hotel forum', why: 'Owners ask there', url: 'https://forum.example.com' }],
    emails: [{ to: 'owner@example.com', subject: 'Hello', body: 'Would you like a sample?' }],
  };
  it('accepts a complete plan and keeps only http(s) links', () => {
    const out = cleanGrow(good);
    expect(out.url).toBe('https://example.com/shop');
    expect(out.places[0].url).toBe('https://forum.example.com/');
    expect(cleanGrow({ ...good, url: 'javascript:alert(1)' })).toBeNull();
    expect(cleanGrow({ ...good, places: [{ name: 'x', url: 'javascript:1' }] }).places[0].url).toBe('');
  });
  it('refuses a plan without buyers, places or emails', () => {
    expect(cleanGrow({ ...good, buyers: '' })).toBeNull();
    expect(cleanGrow({ ...good, places: [] })).toBeNull();
    expect(cleanGrow({ ...good, emails: [{ subject: '', body: 'x' }] })).toBeNull();
  });
});

describe('cleanDayout (maps dayoutClean)', () => {
  it('clamps a date more than 60 days ahead or in the past to today (empty)', () => {
    expect(cleanDayout({ near: 'Bled', date: day(90) }).date).toBe('');
    expect(cleanDayout({ near: 'Bled', date: day(-3) }).date).toBe('');
    expect(cleanDayout({ near: 'Bled', date: day(5) }).date).toBe(day(5));
  });
  it('defaults the party and drops out-of-range ages and unknown interests', () => {
    const out = cleanDayout({ near: 'Bled', adults: 99, kids: [3, 40, 7], km: 7, want: ['swimming', 'mars'] });
    expect(out.adults).toBe(2);
    expect(out.kids).toEqual([3, 7]);
    expect(out.km).toBe(25);
    expect(out.want).toEqual(['swimming']);
  });
  it('needs a place', () => {
    expect(cleanDayout({ near: '  ' })).toBeNull();
  });
});

describe('cleanWidget', () => {
  it('routes by kind and reports unknown kinds and bad input', () => {
    expect(cleanWidget({ kind: 'weather', place: 'Oslo' })).toEqual({ kind: 'weather', input: { place: 'Oslo', units: 'c' } });
    expect(cleanWidget({ kind: 'services' })).toEqual({ kind: 'services', input: {} });
    expect(cleanWidget({ kind: 'toString' }).error).toContain('there is no widget called');
    expect(cleanWidget({ kind: 'web' }).error).toContain('the web widget needs different data');
  });
});

describe('weatherSummary', () => {
  it('states the numbers the model must copy', () => {
    const data = {
      place: 'Bled, Slovenia', unit: '°C', now: { temp: 12, sky: 'Light rain' },
      days: [{ date: '2026-12-02', sky: 'Rain', high: 9, low: 1, rain: 20 }, { date: '2026-12-03', sky: 'Clear', high: 4, low: -2, rain: 0 }],
    };
    expect(weatherSummary(data)).toBe(
      'Weather card shown for Bled, Slovenia: now 12°C and light rain, today 1 to 9°C, rain chance 20%. Next 7 days (use only these numbers): 2026-12-02: Rain, high 9°C, low 1°C, rain 20%; 2026-12-03: Clear, high 4°C, low -2°C, rain 0%.',
    );
  });
});

describe('servicesCard', () => {
  it('reads flisk status --json and keeps the useful fields', () => {
    const stdout = JSON.stringify({ data: { runtime: 'native', resources: [{ name: 'web', type: 'node', stack: 'app', state: 'running', port: 3000 }, { name: '' }], tilt: { readiness: { ready: true } } } });
    const out = servicesCard(stdout);
    expect(out.data).toEqual({ runtime: 'local processes', ready: true, services: [{ name: 'web', type: 'node', stack: 'app', status: 'running', port: 3000 }] });
    expect(out.summary).toBe('Services card shown: web (running).');
  });
  it('says what is missing when there is no JSON or no services', () => {
    expect(servicesCard('not json').error).toContain('flisk up');
    expect(servicesCard('{"data":{"resources":[]}}').error).toBe('flisk status shows no services');
  });
});
