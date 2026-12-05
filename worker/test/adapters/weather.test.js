// The weather adapter with a stubbed fetch: places, forecasts, WMO labels, units, day clamp, cache and refusals.
import { beforeEach, describe, expect, test } from 'bun:test';
import weather from '../../../connectors/weather.json';
import { call, clearWeatherCache, sky } from '../../src/adapters/weather.js';

const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const FC = 'https://api.open-meteo.com/v1/forecast';

// A fetch stub: routes by URL prefix, records every URL it was asked for.
function stub(routes) {
  const urls = [];
  const fetch = async (url, init) => {
    urls.push({ url: String(url), init });
    const key = Object.keys(routes).find((k) => String(url).startsWith(k));
    if (!key) throw new Error(`unexpected url ${url}`);
    const body = routes[key](new URL(String(url)));
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, urls };
}

const kyiv = { name: 'Київ', country: 'Ukraine', latitude: 50.45, longitude: 30.52, population: 2950000 };
const kyivVillage = { name: 'Kyivka', country: 'Ukraine', latitude: 49.1, longitude: 30.1, population: 300 };
const lviv = { name: 'Львів', country: 'Ukraine', latitude: 49.84, longitude: 24.03, population: 720000 };

const forecastBody = {
  current: { temperature_2m: 12.4, apparent_temperature: 10.1, weather_code: 61, wind_speed_10m: 18.6 },
  daily: {
    time: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'],
    temperature_2m_max: [14, 9, 3, -1, 0, 2, 5, 6],
    temperature_2m_min: [6, 1, -2, -4, -3, -1, 0, 1],
    precipitation_probability_max: [80, 20, 0, 10, 5, 0, 30, 40],
    weather_code: [63, 2, 0, 71, 3, 45, 95, 1],
  },
};

const env = {};
beforeEach(() => clearWeatherCache());

describe('find_place', () => {
  test('a Russian spelling is aliased and the biggest match wins', async () => {
    const s = stub({ [GEO]: () => ({ results: [kyivVillage, kyiv] }) });
    const place = await call({ action: 'find_place', args: { name: 'Киев' }, env, fetch: s.fetch });
    expect(place).toEqual({ name: 'Київ', admin1: '', country: 'Ukraine', latitude: 50.45, longitude: 30.52, population: 2950000 });
    expect(s.urls.some((u) => u.url.includes(`name=${encodeURIComponent('Київ')}`))).toBe(true);
    expect(s.urls.every((u) => u.url.includes('language=uk'))).toBe(true);
  });

  test('the region (admin1) comes back so two places of one name can be told apart', async () => {
    const bled = { name: 'Bled', admin1: 'Municipality of Bled', country: 'Slovenia', country_code: 'SI', latitude: 46.37, longitude: 14.12, population: 5181 };
    const s = stub({ [GEO]: () => ({ results: [bled] }) });
    const place = await call({ action: 'find_place', args: { name: 'Bled' }, env, fetch: s.fetch });
    expect(place.admin1).toBe('Municipality of Bled');
  });

  test('a Latin name asks in English', async () => {
    const s = stub({ [GEO]: () => ({ results: [{ name: 'Bled', country: 'Slovenia', latitude: 46.37, longitude: 14.11, population: 5000 }] }) });
    const place = await call({ action: 'find_place', args: { name: 'Bled' }, env, fetch: s.fetch });
    expect(place.name).toBe('Bled');
    expect(s.urls[0].url).toContain('language=en');
    expect(s.urls[0].init.redirect).toBe('manual');
  });

  test('a short name is still asked upstream as typed; the minimum length only limits the shortened prefixes', async () => {
    const rio = { name: 'Rio de Janeiro', country: 'Brazil', latitude: -22.9, longitude: -43.2, population: 6000000 };
    const s = stub({ [GEO]: () => ({ results: [rio] }) });
    const place = await call({ action: 'find_place', args: { name: 'Rio' }, env, fetch: s.fetch });
    expect(place?.country).toBe('Brazil');
    expect(s.urls.some((u) => u.url.includes('name=Rio&'))).toBe(true);
    // Shortened prefixes of a 3-letter name are under the floor, so only the full name is asked.
    expect(s.urls.length).toBe(1);

    const ur = stub({ [GEO]: () => ({ results: [{ name: 'Ur', country: 'Iraq', latitude: 30.9, longitude: 46.1, population: 1000 }] }) });
    expect((await call({ action: 'find_place', args: { name: 'Ur' }, env, fetch: ur.fetch }))?.country).toBe('Iraq');
    expect(ur.urls.some((u) => u.url.includes('name=Ur&'))).toBe(true);
  });

  test('the population floor drops a small place', async () => {
    const s = stub({ [GEO]: () => ({ results: [kyivVillage] }) });
    expect(await call({ action: 'find_place', args: { name: 'Kyivka', minPopulation: 100000 }, env, fetch: s.fetch })).toBeNull();
    expect((await call({ action: 'find_place', args: { name: 'Kyivka' }, env, fetch: stub({ [GEO]: () => ({ results: [kyivVillage] }) }).fetch })).name).toBe('Kyivka');
  });

  test('a mistyped Latin name is not shortened into a real place (Atlantis-xyz, Parisqqq, Londonxyz are null)', async () => {
    // The geocoder knows only the real names: a shortened prefix would find Atlantis Island, Paris, London.
    const known = {
      'Atlantis': { name: 'Atlantis Island', country: 'United States', latitude: 1, longitude: 2 },
      'Paris': { name: 'Paris', country: 'France', latitude: 48.85, longitude: 2.35, population: 2100000 },
      'London': { name: 'London', country: 'United Kingdom', latitude: 51.5, longitude: -0.12, population: 8900000 },
    };
    const routes = Object.fromEntries(
      Object.entries(known).map(([n, r]) => [`${GEO}?name=${n}&`, () => ({ results: [r] })]),
    );
    routes[GEO] = () => ({ results: [] });
    for (const name of ['Atlantis-xyz', 'Parisqqq', 'Londonxyz']) {
      const s = stub(routes);
      expect(await call({ action: 'find_place', args: { name }, env, fetch: s.fetch })).toBeNull();
      // Only the name as typed is asked upstream: no shortened prefix for Latin input.
      expect(s.urls.map((u) => new URL(u.url).searchParams.get('name'))).toEqual([name]);
    }
  });

  test('a Latin name with no population matches only when the name is exact', async () => {
    const atlantis = { name: 'Atlantis Island', country: 'United States', latitude: 1, longitude: 2, population: null };
    const exact = stub({ [GEO]: () => ({ results: [{ ...atlantis, name: 'Atlantis' }] }) });
    expect((await call({ action: 'find_place', args: { name: 'atlantis' }, env, fetch: exact.fetch }))?.name).toBe('Atlantis');
    const loose = stub({ [GEO]: () => ({ results: [atlantis] }) });
    expect(await call({ action: 'find_place', args: { name: 'Atlantis' }, env, fetch: loose.fetch })).toBeNull();
  });

  test('a Cyrillic prefix hit with no population is not a place either', async () => {
    // "Дніпрові" is not in the alias list, so its shortened prefix "Дніпро" is the only way to a hit: a size-less one is no place.
    const s = stub({ [GEO]: () => ({ results: [{ name: 'Дніпро', country: 'Ukraine', latitude: 48.46, longitude: 35.04, population: null }] }) });
    expect(await call({ action: 'find_place', args: { name: 'Дніпрові' }, env, fetch: s.fetch })).toBeNull();
  });

  test('no match answers null, not an error', async () => {
    const s = stub({ [GEO]: () => ({}) });
    expect(await call({ action: 'find_place', args: { name: 'Nowhereville' }, env, fetch: s.fetch })).toBeNull();
  });

  test('an outage at the geocoder is a 502, never read as no matching place', async () => {
    const down = async () => { throw new Error('connection reset'); };
    await expect(call({ action: 'find_place', args: { name: 'Outageville' }, env, fetch: down })).rejects.toMatchObject({ status: 502 });
    const serverError = async () => new Response('oops', { status: 500 });
    await expect(call({ action: 'find_place', args: { name: 'Outageville' }, env, fetch: serverError })).rejects.toMatchObject({ status: 502 });
    const html = async () => new Response('<html>maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    await expect(call({ action: 'find_place', args: { name: 'Outageville' }, env, fetch: html })).rejects.toMatchObject({ status: 502 });
  });

  test('a 200 JSON array from the geocoder is an outage (502), never read as no matching place', async () => {
    const arrayBody = async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    await expect(call({ action: 'find_place', args: { name: 'Arrayville' }, env, fetch: arrayBody })).rejects.toMatchObject({ status: 502 });
  });

  test('an empty results array is no match (null), even though the upstream answered', async () => {
    const s = stub({ [GEO]: () => ({ results: [] }) });
    expect(await call({ action: 'find_place', args: { name: 'Nowhereville' }, env, fetch: s.fetch })).toBeNull();
  });

  test('one failed spelling does not hide a match from another spelling', async () => {
    // "Львові" is tried as typed and shortened; the typed one fails, the shortened one finds Lviv.
    const fetch = async (url) => {
      if (decodeURIComponent(String(url)).includes('name=Львові')) throw new Error('flaky');
      return new Response(JSON.stringify({ results: [lviv] }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const place = await call({ action: 'find_place', args: { name: 'Львові' }, env, fetch });
    expect(place.name).toBe('Львів');
  });

  test('a name that ends in an emoji or another astral character is not an error', async () => {
    // Shortening by UTF-16 code units splits the surrogate pair; encodeURIComponent throws on the lone half.
    for (const name of ['Kyiv\u{1F600}', 'Odesa\u{1F600}', '\u{1F327}\uFE0F\u{1F327}\uFE0F\u{1F327}\uFE0F']) {
      const s = stub({ [GEO]: () => ({ results: [] }) });
      await expect(call({ action: 'find_place', args: { name }, env, fetch: s.fetch })).resolves.toBeNull();
    }
  });

  test('a name with a lone surrogate is refused 400 before any fetch, never answered 200 null', async () => {
    for (const name of ['Kyiv\uD83D', '\uD800Kyiv', 'Kyiv\uDE00 ']) {
      const s = stub({ [GEO]: () => ({ results: [] }) });
      await expect(call({ action: 'find_place', args: { name }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
      expect(s.urls.length).toBe(0);
    }
  });

  test('a name that is empty or longer than 120 characters is refused 400', async () => {
    const s = stub({});
    await expect(call({ action: 'find_place', args: { name: '' }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'find_place', args: { name: 'x'.repeat(121) }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    expect(s.urls.length).toBe(0);
  });

  test('a minPopulation that is not a number or a numeric string is refused 400, never read as 1 or 0', async () => {
    const s = stub({ [GEO]: () => ({ results: [kyiv] }) });
    for (const minPopulation of [true, false, [], {}, '', 'abc']) {
      await expect(call({ action: 'find_place', args: { name: 'Kyiv', minPopulation }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.urls.length).toBe(0);
    const ok = await call({ action: 'find_place', args: { name: 'Kyiv', minPopulation: '100000' }, env, fetch: stub({ [GEO]: () => ({ results: [kyiv] }) }).fetch });
    expect(ok.name).toBe('Київ');
  });
});

describe('forecast', () => {
  test('weather forecast description names humidity and hours', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const out = await call({ action: 'forecast', args: { latitude: 50, longitude: 30 }, env, fetch: s.fetch });
    const forecast = weather.capabilities.find((c) => c.id === 'forecast');
    expect(forecast.does).toMatch(/humidity.*may be null/);
    expect(forecast.does).toMatch(/hours.*24 hours/);
    expect(Object.keys(forecast.output).sort()).toEqual(Object.keys(out).sort());
  });

  test('now and seven days, with WMO labels and the chosen unit', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const out = await call({ action: 'forecast', args: { latitude: 50.4501, longitude: 30.5234 }, env, fetch: s.fetch });
    expect(out.units).toBe('c');
    expect(out.now).toEqual({ temp: 12.4, feelsLike: 10.1, sky: 'light rain', windKmh: 18.6, humidity: null });
    expect(out.hours).toEqual([]);
    expect(out.days.length).toBe(7);
    expect(out.days[0]).toEqual({ date: '2026-12-01', min: 6, max: 14, rainPct: 80, sky: 'rain' });
    expect(out.days[3].sky).toBe('light snow');
    expect(out.days[6].sky).toBe('thunderstorm');
    expect(s.urls[0].url).toContain('latitude=50.45');
    expect(s.urls[0].url).toContain('temperature_unit=celsius');
  });

  test('humidity and the next 24 hours every 3rd hour, from the current hour on', async () => {
    const time = Array.from({ length: 48 }, (_, i) => `2026-12-01T${String(i % 24).padStart(2, '0')}:00`).map((t, i) => (i >= 24 ? t.replace('12-01', '12-02') : t));
    const body = { ...forecastBody, current: { ...forecastBody.current, time: '2026-12-01T10:15', relative_humidity_2m: 91 }, hourly: { time, temperature_2m: time.map((_, i) => i) } };
    const s = stub({ [FC]: () => body });
    const out = await call({ action: 'forecast', args: { latitude: 5, longitude: 6 }, env, fetch: s.fetch });
    expect(out.now.humidity).toBe(91);
    expect(out.hours.map((h) => h.time)).toEqual(['10:00', '13:00', '16:00', '19:00', '22:00', '01:00', '04:00', '07:00']);
    expect(out.hours[0].temp).toBe(10);
    expect(s.urls[0].url).toContain('hourly=temperature_2m');
    expect(s.urls[0].url).toContain('relative_humidity_2m');
  });

  test('units f asks Open-Meteo for Fahrenheit and keeps wind in km/h', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const out = await call({ action: 'forecast', args: { latitude: 1, longitude: 2, units: 'f' }, env, fetch: s.fetch });
    expect(out.units).toBe('f');
    expect(s.urls[0].url).toContain('temperature_unit=fahrenheit');
    expect(out.now.windKmh).toBe(18.6);
  });

  test('days is clamped to 1 to 7', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const low = await call({ action: 'forecast', args: { latitude: 1, longitude: 2, days: 0 }, env, fetch: s.fetch });
    expect(low.days.length).toBe(1);
    expect(s.urls[0].url).toContain('forecast_days=1');
    const high = await call({ action: 'forecast', args: { latitude: 3, longitude: 2, days: 99 }, env, fetch: s.fetch });
    expect(high.days.length).toBe(7);
    expect(s.urls[1].url).toContain('forecast_days=7');
  });

  test('a latitude or longitude that is not a number is refused 400, never read as 0 or 1', async () => {
    const s = stub({});
    const bad = [null, '', '   ', [], true, false, {}, 'abc'];
    for (const v of bad) {
      await expect(call({ action: 'forecast', args: { latitude: v, longitude: 14.51 }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
      await expect(call({ action: 'forecast', args: { latitude: 50.45, longitude: v }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.urls.length).toBe(0);
  });

  test('a latitude or longitude sent as a numeric string is still accepted', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const out = await call({ action: 'forecast', args: { latitude: '50.4501', longitude: ' 30.5234 ' }, env, fetch: s.fetch });
    expect(out.days.length).toBe(7);
    expect(s.urls[0].url).toContain('latitude=50.45');
    expect(s.urls[0].url).toContain('longitude=30.52');
  });

  test('units that is null takes the default c, the same as leaving it out', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const out = await call({ action: 'forecast', args: { latitude: 50.4501, longitude: 30.5234, units: null }, env, fetch: s.fetch });
    expect(out.units).toBe('c');
    expect(s.urls[0].url).toContain('temperature_unit=celsius');
  });

  test('days that is null takes the default 7, the same as units that is null takes c', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const out = await call({ action: 'forecast', args: { latitude: 50.4501, longitude: 30.5234, days: null }, env, fetch: s.fetch });
    expect(out.days.length).toBe(7);
    expect(s.urls[0].url).toContain('forecast_days=7');
  });

  test('days that is empty, boolean or an array is refused 400 instead of clamping to 1', async () => {
    const s = stub({});
    for (const days of ['', true, []]) {
      await expect(call({ action: 'forecast', args: { latitude: 1, longitude: 2, days }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.urls.length).toBe(0);
  });

  test('a second call within ten minutes makes no upstream fetch', async () => {
    const s = stub({ [FC]: () => forecastBody });
    const args = { latitude: 50.4501, longitude: 30.5234 };
    await call({ action: 'forecast', args, env, fetch: s.fetch });
    await call({ action: 'forecast', args, env, fetch: s.fetch });
    expect(s.urls.length).toBe(1);
  });

  test('units that is not a string is refused 400, never coerced (["f"] is not f)', async () => {
    const s = stub({});
    for (const units of [['f'], ['c'], true, 1, {}, 'F ']) {
      await expect(call({ action: 'forecast', args: { latitude: 1, longitude: 1, units }, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.urls.length).toBe(0);
  });

  test('bad coordinates, units or days are refused 400 before any fetch', async () => {
    const s = stub({});
    for (const args of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: 181 }, { latitude: 0, longitude: 0, units: 'k' }, { latitude: 0, longitude: 0, days: 'x' }]) {
      await expect(call({ action: 'forecast', args, env, fetch: s.fetch })).rejects.toMatchObject({ status: 400 });
    }
    expect(s.urls.length).toBe(0);
  });

  test('an upstream that gives no forecast is a 502', async () => {
    const fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    await expect(call({ action: 'forecast', args: { latitude: 5, longitude: 5 }, env, fetch })).rejects.toMatchObject({ status: 502 });
  });

  test('a partial upstream (daily arrays missing) is the same 502, never a raw engine error', async () => {
    const partial = [
      { current: {}, daily: { time: ['2026-12-02'] } },
      { current: forecastBody.current, daily: { time: ['2026-12-02'], temperature_2m_min: [1], temperature_2m_max: [9], precipitation_probability_max: [20] } },
      { current: forecastBody.current, daily: { time: ['2026-12-02'], temperature_2m_min: [1], temperature_2m_max: [9], weather_code: [2] } },
      { current: forecastBody.current, daily: { time: ['2026-12-02'], temperature_2m_min: 'x', temperature_2m_max: [9], precipitation_probability_max: [20], weather_code: [2] } },
    ];
    for (const body of partial) {
      clearWeatherCache();
      const fetch = async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      const err = await call({ action: 'forecast', args: { latitude: 5, longitude: 5 }, env, fetch }).catch((e) => e);
      expect(err.status).toBe(502);
      expect(err.message).toBe('the weather service did not answer');
    }
  });

  test('WEATHER_URL from platform env is used when https; a plain http value is ignored', async () => {
    const s = stub({ 'https://staging.example/fc': () => forecastBody });
    await call({ action: 'forecast', args: { latitude: 7, longitude: 7 }, env: { WEATHER_URL: 'https://staging.example/fc' }, fetch: s.fetch });
    expect(s.urls[0].url.startsWith('https://staging.example/fc?')).toBe(true);
    const t = stub({ [FC]: () => forecastBody });
    await call({ action: 'forecast', args: { latitude: 8, longitude: 8 }, env: { WEATHER_URL: 'http://evil.example/fc' }, fetch: t.fetch });
    expect(t.urls[0].url.startsWith(FC)).toBe(true);
  });
});

describe('sky and the action switch', () => {
  test('every WMO code the old tables covered has a label, and an unknown code is unknown', () => {
    for (const code of [0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 97, 99]) {
      expect(sky(code)).not.toBe('unknown');
    }
    expect(sky(1234)).toBe('unknown');
  });
  test('an unknown action is refused 400', async () => {
    await expect(call({ action: 'talk', args: {}, env, fetch: stub({}).fetch })).rejects.toMatchObject({ status: 400 });
  });
});

describe('upstream body size', () => {
  // A hostile or broken upstream answers with a body far over the gateway's HTTP cap: it must be a 502 and never reach the caller.
  test('a 3 MB find_place body answers 502 and is not returned', async () => {
    const big = { results: [{ name: 'A'.repeat(3 * 1024 * 1024), country: 'X', latitude: 1, longitude: 2, population: 10 }] };
    const fetch = async () => new Response(JSON.stringify(big), { status: 200, headers: { 'content-type': 'application/json' } });
    const err = await call({ action: 'find_place', args: { name: 'Kyiv' }, env, fetch }).then(
      () => null,
      (e) => e,
    );
    expect(err).not.toBeNull();
    expect(err.status).toBe(502);
  });

  test('a 3 MB forecast body answers 502 and is not returned', async () => {
    const big = { ...forecastBody, padding: 'A'.repeat(3 * 1024 * 1024) };
    const fetch = async () => new Response(JSON.stringify(big), { status: 200, headers: { 'content-type': 'application/json' } });
    const err = await call({ action: 'forecast', args: { latitude: 50, longitude: 30 }, env, fetch }).then(
      () => null,
      (e) => e,
    );
    expect(err).not.toBeNull();
    expect(err.status).toBe(502);
  });
});
