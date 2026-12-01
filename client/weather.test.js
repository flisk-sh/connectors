import { expect, test } from 'bun:test';
import { parseWeatherCommand } from './weather.js';

test('the place keeps its casing and drops trailing punctuation', () => {
  expect(parseWeatherCommand("what's the weather in Bled?")).toEqual({ cmd: 'forecast', place: 'Bled' });
  expect(parseWeatherCommand('Weather for New York...')).toEqual({ cmd: 'forecast', place: 'New York' });
});

test('every starting phrase works', () => {
  expect(parseWeatherCommand('whats the forecast at Ljubljana')).toEqual({ cmd: 'forecast', place: 'Ljubljana' });
  expect(parseWeatherCommand('what is the weather for Oslo')).toEqual({ cmd: 'forecast', place: 'Oslo' });
  expect(parseWeatherCommand('forecast in Kyiv')).toEqual({ cmd: 'forecast', place: 'Kyiv' });
  expect(parseWeatherCommand('please tell me weather in Bled')).toEqual({ cmd: 'forecast', place: 'Bled' });
});

test('a curly apostrophe is read like a straight one', () => {
  expect(parseWeatherCommand('what’s the weather in Bled')).toEqual({ cmd: 'forecast', place: 'Bled' });
});

test('not a weather place question: no place, a different word, or a weather app', () => {
  expect(parseWeatherCommand("what's the weather like")).toBeNull();
  expect(parseWeatherCommand('weather app for my shop')).toBeNull();
  expect(parseWeatherCommand('weather in ')).toBeNull();
  expect(parseWeatherCommand('how does the weather API work')).toBeNull();
  expect(parseWeatherCommand('')).toBeNull();
  expect(parseWeatherCommand(null)).toBeNull();
});

test('input over 200 characters is refused', () => {
  expect(parseWeatherCommand('weather in ' + 'a'.repeat(200))).toBeNull();
});

test('a long run of trailing punctuation is handled in linear time', () => {
  const t0 = Date.now();
  const out = parseWeatherCommand('weather in Bled' + '.'.repeat(150));
  expect(out).toEqual({ cmd: 'forecast', place: 'Bled' });
  expect(Date.now() - t0).toBeLessThan(200);
});
