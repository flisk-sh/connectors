// PDFs through the gateway: the read_text args budget is the size the request body can carry (1 MB, see http.js), not the
// flat 64 KB args cap that refused every PDF over about 48 KB. A PDF padded past 48 KB used to answer 400 args, and chat
// then fell back to its own extractor without a word.
import { describe, expect, test } from 'bun:test';
import { createCatalog } from '../src/catalog.js';
import { CATALOG } from '../src/catalog.generated.js';
import { appAuth, harness } from './support.js';

const catalog = () => createCatalog(CATALOG);
const KB = 1024;

// A one-page PDF whose uncompressed stream carries the text, padded with spaces to about size bytes.
function pdfOfSize(size) {
  const head = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 0 >>\nstream\nBT (Receipt 99) Tj ET\n', 'latin1');
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  const pad = Buffer.alloc(Math.max(0, size - head.length - tail.length), 0x20);
  return Buffer.concat([head, pad, tail]);
}

const read = (h, files, auth) => h.post('/api/call', { connector: 'ocr', action: 'read_text', args: { files } }, { auth });

describe('ocr read_text takes real PDFs through /api/call', () => {
  test('a single 700 KB PDF is read: 200 with its text, not a 400 args refusal', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => new Response('{}') });
    const pdf = pdfOfSize(700 * KB);
    const res = await read(h, [{ name: 'big.pdf', data: pdf.toString('base64') }], await appAuth(['read']));
    expect(res.status).toBe(200);
    expect((await res.json()).result.data.results).toEqual([{ name: 'big.pdf', isPdf: true, text: 'Receipt 99' }]);
  });

  test('a 49 KB PDF (over the old 64 KB args cap once base64 is added) is read', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => new Response('{}') });
    const res = await read(h, [{ name: 'small.pdf', data: pdfOfSize(49 * KB).toString('base64') }], await appAuth(['read']));
    expect(res.status).toBe(200);
  });

  test('five 130 KB PDFs in one call are all read, in order', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => new Response('{}') });
    const files = Array.from({ length: 5 }, (_, i) => ({ name: `p${i}.pdf`, data: pdfOfSize(130 * KB).toString('base64') }));
    const res = await read(h, files, await appAuth(['read']));
    expect(res.status).toBe(200);
    const results = (await res.json()).result.data.results;
    expect(results.map((r) => r.name)).toEqual(files.map((f) => f.name));
    expect(results.every((r) => r.isPdf && r.text === 'Receipt 99')).toBe(true);
  });

  test('a 1 MB PDF is past the request body cap: 413 too_large, never a silent fallback', async () => {
    const h = harness({ catalog: catalog(), fetch: async () => new Response('{}') });
    const res = await read(h, [{ name: 'huge.pdf', data: pdfOfSize(1024 * KB).toString('base64') }], await appAuth(['read']));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too_large' });
  });
});
