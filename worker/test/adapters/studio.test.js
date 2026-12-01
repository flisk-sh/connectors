// The studio adapter: two links, no request made, unknown actions refused.
import { describe, expect, test } from 'bun:test';
import { call } from '../../src/adapters/studio.js';

describe('studio links', () => {
  test('open_editor answers the photo editor link', async () => {
    expect(await call({ action: 'open_editor', args: {} })).toEqual({ url: 'https://studio.flisk.si/#editor' });
  });

  test('open_pdf_tools answers the PDF tools link', async () => {
    expect(await call({ action: 'open_pdf_tools', args: {} })).toEqual({ url: 'https://studio.flisk.si/#merge' });
  });

  test('no request is made, so an upstream error cannot happen', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new Error('studio must not fetch');
    };
    try {
      await call({ action: 'open_editor', args: {} });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('an unknown action, even a prototype key, is refused', async () => {
    await expect(call({ action: 'constructor', args: {} })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'open_all', args: {} })).rejects.toMatchObject({ status: 400 });
  });
});
