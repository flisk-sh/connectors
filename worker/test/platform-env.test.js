// platformEnvOf: adapters see only the platform names a connector lists, strings and service bindings (ADR 0107).
import { describe, expect, test } from 'bun:test';
import { platformEnvOf } from '../src/gateway.js';

describe('platformEnvOf', () => {
  test('passes listed strings and listed service bindings, and nothing else', () => {
    const binding = { fetch: async () => new Response('') };
    const env = { MAPS: binding, MAPS_URL: 'https://staging.example', SECRET_OTHER: 'x', NOT_A_STRING: { a: 1 } };
    const out = platformEnvOf({ platformEnv: ['MAPS', 'MAPS_URL', 'NOT_A_STRING', 'MISSING'] }, env);
    expect(out.MAPS).toBe(binding);
    expect(out.MAPS_URL).toBe('https://staging.example');
    expect(out).not.toHaveProperty('SECRET_OTHER');
    expect(out).not.toHaveProperty('NOT_A_STRING');
    expect(out).not.toHaveProperty('MISSING');
  });

  test('a connector with no platformEnv gets an empty object', () => {
    expect(platformEnvOf({}, { MAPS: { fetch() {} } })).toEqual({});
    expect(platformEnvOf({ platformEnv: ['MAPS'] }, undefined)).toEqual({});
  });
});
