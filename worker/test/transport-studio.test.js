// The four ADR 0111 connectors through the gateway: studio and ocr (adapters), citable (generic GET), voice (refusals only,
// the socket is never opened in tests). Every action here is a read; none has a write or spend action.
import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { appAuth, harness } from './support.js';
import { transportOf } from '../src/gateway.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const catalog = () => createCatalog(CATALOG);
const pdf = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 30 /Filter /FlateDecode >>\nstream\n', 'latin1'),
  deflateSync(Buffer.from('BT (Receipt 99) Tj ET', 'latin1')),
  Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
]);

describe('the connectors are reads only, and each one has a transport', () => {
  test.each(['voice', 'ocr', 'citable', 'studio'])('%s has no write or spend action', (name) => {
    const desc = catalog().get(name);
    expect(desc).toBeDefined();
    expect(desc.capabilities.every((c) => c.access === 'read')).toBe(true);
  });

  test('studio and ocr and voice run through their adapter, citable through the generic GET', () => {
    for (const [name, id] of [['studio', 'open_editor'], ['ocr', 'read_text'], ['voice', 'speak'], ['citable', 'check']]) {
      const desc = catalog().get(name);
      const cap = desc.capabilities.find((c) => c.id === id);
      expect(transportOf(desc, cap)).toBe(name === 'citable' ? 'http' : 'adapter');
    }
  });
});

describe('studio through the gateway', () => {
  test('open_editor answers the link, wrapped as untrusted data', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => json({}) });
    const res = await h.post('/api/call', { connector: 'studio', action: 'open_pdf_tools', args: {} }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(200);
    expect((await res.json()).result).toEqual({ untrusted: true, source: 'studio', data: { url: 'https://studio.flisk.si/#merge' } });
  });

  test('a read with no read scope is refused', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => json({}) });
    const res = await h.post('/api/call', { connector: 'studio', action: 'open_editor', args: {} }, { auth: await appAuth(['write']) });
    expect(res.status).toBe(403);
  });
});

describe('citable through the generic GET transport', () => {
  test('the page URL is encoded into the query and nothing else is sent', async () => {
    const calls = [];
    const h = harness({
      catalog: catalog(),
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return json({ score: 82, grade: 'B', checks: [{ title: 'robots.txt', status: 'pass', summary: 'ok' }] });
      },
    });
    const res = await h.post(
      '/api/call',
      { connector: 'citable', action: 'check', args: { url: 'https://example.com/a b?x=1&y=2', extra: 'ignored' } },
      { auth: await appAuth(['read']) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).result.data.grade).toBe('B');
    expect(calls[0].url).toBe('https://citable.flisk.si/api/check?url=https%3A%2F%2Fexample.com%2Fa%20b%3Fx%3D1%26y%3D2');
    expect(calls[0].init.redirect).toBe('manual');
  });

  test('a page URL that contains the word mutation or subscription is still checked (a pinned GET carries no document)', async () => {
    const calls = [];
    const h = harness({ catalog: catalog(), fetch: async (u) => (calls.push(String(u)), json({ score: 70, grade: 'C', checks: [] })) });
    for (const url of ['https://en.wikipedia.org/wiki/Mutation', 'https://example.com/subscription-plans']) {
      const res = await h.post('/api/call', { connector: 'citable', action: 'check', args: { url } }, { auth: await appAuth(['read']) });
      expect(res.status).toBe(200);
      expect((await res.json()).result.source).toBe('citable');
    }
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('url=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FMutation');
  });

  test('an upstream error is a 502, and a missing url is a 400 with nothing fetched', async () => {
    const h502 = harness({ catalog: catalog(), fetch: async () => new Response('down', { status: 503 }) });
    const r502 = await h502.post('/api/call', { connector: 'citable', action: 'check', args: { url: 'https://example.com' } }, { auth: await appAuth(['read']) });
    expect(r502.status).toBe(502);
    const calls = [];
    const h400 = harness({ catalog: catalog(), fetch: async (u) => (calls.push(u), json({})) });
    const r400 = await h400.post('/api/call', { connector: 'citable', action: 'check', args: {} }, { auth: await appAuth(['read']) });
    expect(r400.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('ocr and voice through the gateway', () => {
  test('read_text answers the text of the PDF', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => json({}) });
    const res = await h.post(
      '/api/call',
      { connector: 'ocr', action: 'read_text', args: { files: [{ name: 'r.pdf', data: pdf.toString('base64') }] } },
      { auth: await appAuth(['read']) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).result.data.results).toEqual([{ name: 'r.pdf', isPdf: true, text: 'Receipt 99' }]);
  });

  test('voice speak with empty text is a 400 and never opens a socket', async () => {
    const calls = [];
    const h = harness({ catalog: catalog(), fetch: async (u) => (calls.push(u), json({})) });
    const res = await h.post('/api/call', { connector: 'voice', action: 'speak', args: { text: '' } }, { auth: await appAuth(['read']) });
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
