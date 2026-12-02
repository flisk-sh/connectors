import { describe, expect, it } from 'bun:test';
import { dayoutClean, formatDirections, parseMapsCommand } from './maps.js';

describe('parseMapsCommand', () => {
  it('parses directions, with a travel mode', () => {
    expect(parseMapsCommand('directions from Ljubljana castle to Bled')).toEqual({ cmd: 'directions', from: 'Ljubljana castle', to: 'Bled', profile: 'car' });
    expect(parseMapsCommand('Please give me directions')).toBeNull();
    expect(parseMapsCommand('route from Porto to Faro on foot.')).toEqual({ cmd: 'directions', from: 'Porto', to: 'Faro', profile: 'foot' });
    expect(parseMapsCommand('navigate from 46.05,14.50 to Bled by bike')).toEqual({ cmd: 'directions', from: '46.05,14.50', to: 'Bled', profile: 'bike' });
  });

  it('needs both ends', () => {
    expect(parseMapsCommand('directions to Bled')).toBeNull();
    expect(parseMapsCommand('directions from Bled')).toBeNull();
    expect(parseMapsCommand('directions from to Bled')).toBeNull();
  });

  it('parses place searches and keeps the name as typed', () => {
    expect(parseMapsCommand('find place Pharmacy Ljubljana')).toEqual({ cmd: 'find-place', query: 'Pharmacy Ljubljana' });
    expect(parseMapsCommand('find a place Bled')).toEqual({ cmd: 'find-place', query: 'Bled' });
    expect(parseMapsCommand('show Tivoli Park on the map')).toEqual({ cmd: 'find-place', query: 'Tivoli Park' });
    expect(parseMapsCommand('find place')).toBeNull();
  });

  it('ignores questions, code requests and long text', () => {
    expect(parseMapsCommand('how do I get directions from A to B')).toBeNull();
    expect(parseMapsCommand('build a maps app')).toBeNull();
    expect(parseMapsCommand(`directions from ${'a'.repeat(200)} to b`)).toBeNull();
    expect(parseMapsCommand('')).toBeNull();
  });
});

describe('formatDirections', () => {
  const step = (meters, text = `Step (${meters} m)`) => ({ text, meters });

  it('keeps a short route whole, but drops the roundabout exits', () => {
    const f = formatDirections({
      summary: 'Route',
      steps: [step(100, 'Start'), step(50, 'Leave the roundabout'), step(400, 'Turn left'), step(900, 'Arrive')],
      mapUrl: 'https://maps.flisk.si/r/1',
    });
    expect(f.steps).toEqual(['Start', 'Turn left', 'Arrive']);
    expect(f.total).toBe(4);
    expect(f.truncated).toBe(true);
    expect(f.mapUrl).toBe('https://maps.flisk.si/r/1');
  });

  it('thins a long route to its first 8 steps, a gap and its last 3', () => {
    const steps = [];
    for (let i = 0; i < 30; i++) steps.push(step(1500, `S${i}`));
    const f = formatDirections({ summary: 'Long', steps });
    expect(f.steps).toEqual(['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', '…', 'S27', 'S28', 'S29']);
    expect(f.total).toBe(30);
    expect(f.truncated).toBe(true);
  });

  it('a long route keeps the first, the last and every leg of a kilometre or more', () => {
    const steps = [];
    for (let i = 0; i < 20; i++) steps.push(step(i === 10 || i === 19 ? 42000 : 100, `S${i}`));
    const f = formatDirections({ summary: 'Motorway', steps });
    expect(f.steps).toEqual(['S0', 'S10', 'S19']);
    expect(f.total).toBe(20);
    expect(f.truncated).toBe(true);
  });

  it('an empty answer has no steps', () => {
    expect(formatDirections({})).toEqual({ summary: '', steps: [], total: 0, truncated: false, mapUrl: '' });
  });
});

describe('dayoutClean', () => {
  const ahead = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

  it('needs a place to search near', () => {
    expect(dayoutClean({ near: '  ' })).toBeNull();
    expect(dayoutClean({})).toBeNull();
  });

  it('keeps a date within 60 days ahead, and replaces any other with today', () => {
    expect(dayoutClean({ near: 'Breda', date: ahead(3) }).date).toBe(ahead(3));
    expect(dayoutClean({ near: 'Breda', date: '2020-01-01' }).date).toBe('');
    expect(dayoutClean({ near: 'Breda', date: ahead(200) }).date).toBe('');
    expect(dayoutClean({ near: 'Breda', date: 'next Friday' }).date).toBe('');
    expect(dayoutClean({ near: 'Breda' }).date).toBe('');
  });

  it('falls back to the defaults for numbers out of range and drops unknown interests', () => {
    expect(dayoutClean({ near: 'Breda', adults: 99, km: 7, kids: [3, 18, 'x', 7], want: ['Swimming', 'golf', 'sights'] })).toEqual({
      near: 'Breda',
      date: '',
      adults: 2,
      kids: [3, 7],
      km: 25,
      want: ['swimming', 'sights'],
      indoor: false,
    });
  });

  it('indoor is only true when asked for as true', () => {
    expect(dayoutClean({ near: 'Breda', indoor: true }).indoor).toBe(true);
    expect(dayoutClean({ near: 'Breda', indoor: 'yes' }).indoor).toBe(false);
  });

  it('reads kids as a list or comma separated text, and numeric strings as ages', () => {
    expect(dayoutClean({ near: 'Bled', kids: '3,7' }).kids).toEqual([3, 7]);
    expect(dayoutClean({ near: 'Bled', kids: ['3', '7'] }).kids).toEqual([3, 7]);
    expect(dayoutClean({ near: 'Bled', kids: ' 3 , 18, x ' }).kids).toEqual([3]);
  });

  it('reads want as a list or comma separated text', () => {
    expect(dayoutClean({ near: 'Bled', want: 'swimming,sights' }).want).toEqual(['swimming', 'sights']);
    expect(dayoutClean({ near: 'Bled', want: ' Swimming , golf ' }).want).toEqual(['swimming']);
  });

  it('reads km and adults from numeric strings, and falls back when out of range', () => {
    expect(dayoutClean({ near: 'Bled', km: '10' }).km).toBe(10);
    expect(dayoutClean({ near: 'Bled', km: '7' }).km).toBe(25);
    expect(dayoutClean({ near: 'Bled', adults: '3' }).adults).toBe(3);
    expect(dayoutClean({ near: 'Bled', adults: ' 4 ' }).adults).toBe(4);
    expect(dayoutClean({ near: 'Bled', adults: 'many' }).adults).toBe(2);
    expect(dayoutClean({ near: 'Bled', adults: '99' }).adults).toBe(2);
  });

  it('reads indoor as the text true', () => {
    expect(dayoutClean({ near: 'Bled', indoor: 'true' }).indoor).toBe(true);
    expect(dayoutClean({ near: 'Bled', indoor: 'false' }).indoor).toBe(false);
  });
});
