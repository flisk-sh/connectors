import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalog, kindOf } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixtureCatalog = () => {
  const source = {};
  for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith('.json'))) {
    source[f.slice(0, -5)] = JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'));
  }
  return createCatalog(source);
};

describe('kind derivation', () => {
  test('an explicit valid kind wins', () => {
    expect(kindOf({ kind: 'user-key', auth: 'none' })).toBe('user-key');
  });
  test('derives from auth and oauth when kind is missing', () => {
    expect(kindOf({ auth: 'none' })).toBe('none');
    expect(kindOf({ auth: 'login.flisk.si', oauth: { pkce: 'S256' } })).toBe('oauth');
    expect(kindOf({ auth: 'fleet-key' })).toBe('platform');
    expect(kindOf({ auth: 'host-key' })).toBe('platform');
    expect(kindOf({ auth: 'google-api-key' })).toBe('platform');
    expect(kindOf({ auth: 'linear-oauth' })).toBe('user-key');
  });
  test('an invalid kind falls back to derivation', () => {
    expect(kindOf({ kind: 'bogus', auth: 'fleet-key' })).toBe('platform');
  });
});

describe('catalog lookups', () => {
  test('the generated catalog has every connector file with a kind', () => {
    const cat = createCatalog(CATALOG);
    expect(cat.names()).toContain('thor');
    expect(cat.get('thor').kind).toBe('oauth');
    expect(cat.get('fleet-computers').kind).toBe('platform');
    expect(cat.get('maps').kind).toBe('none');
  });
  test('an injected catalog answers capability lookups', () => {
    const cat = fixtureCatalog();
    expect(cat.get('fake').kind).toBe('oauth');
    expect(cat.capability('fake', 'items_list').access).toBe('read');
    expect(cat.capability('fake', 'nope')).toBeNull();
    expect(cat.get('nothere')).toBeNull();
    expect(cat.get('__proto__')).toBeNull();
    expect(cat.get('Bad Name')).toBeNull();
  });
});
