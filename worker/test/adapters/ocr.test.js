// The OCR adapter: embedded PDF text (ported from chat test/ocr.test.js), file refusals and the per-file cap.
import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { call, MAX_BYTES, MAX_FILES } from '../../src/adapters/ocr.js';

function makePdf(streamBody, { flate = false } = {}) {
  const payload = flate ? deflateSync(Buffer.from(streamBody, 'latin1')) : Buffer.from(streamBody, 'latin1');
  const dict = flate ? `<< /Length ${payload.length} /Filter /FlateDecode >>` : `<< /Length ${payload.length} >>`;
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n', 'latin1'),
    Buffer.from(`${dict}\nstream\n`, 'latin1'),
    payload,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

const b64 = (buf) => Buffer.from(buf).toString('base64');
const read = (files) => call({ action: 'read_text', args: { files } });

describe('PDF text', () => {
  test('reads uncompressed literal strings, TJ arrays, and escaped parens', async () => {
    const pdf = makePdf('BT /F1 12 Tf 72 720 Td (Invoice #104 \\(Paid\\)) Tj 0 -14 Td [(Total: ) -10 ($42.00)] TJ ET');
    expect(await read([{ name: 'bill.pdf', data: b64(pdf) }])).toEqual({
      results: [{ name: 'bill.pdf', isPdf: true, text: 'Invoice #104 (Paid)\nTotal: $42.00' }],
    });
  });

  test('a large negative TJ kerning number between strings is a word space', async () => {
    const pdf = makePdf('BT /F1 12 Tf 72 720 Td [(Hello) -250 (World)] TJ ET');
    expect(await read([{ name: 'tex.pdf', data: b64(pdf) }])).toEqual({
      results: [{ name: 'tex.pdf', isPdf: true, text: 'Hello World' }],
    });
  });

  test('inflates FlateDecode streams and decodes UTF-16BE hex strings', async () => {
    const pdf = makePdf('BT (Flate line one) Tj T* <FEFF00480069> Tj ET', { flate: true });
    const out = await read([{ name: 'a.pdf', data: b64(pdf) }]);
    expect(out.results[0].text).toBe('Flate line one\nHi');
  });

  test('a scan with no text layer is a PDF with empty text; a non-PDF is reported, not read', async () => {
    const out = await read([
      { name: 'scan.pdf', data: b64(makePdf('q 100 0 0 100 0 0 cm /Im0 Do Q')) },
      { name: 'notes.txt', data: b64(Buffer.from('not a pdf, just words')) },
    ]);
    expect(out.results).toEqual([
      { name: 'scan.pdf', isPdf: true, text: '' },
      { name: 'notes.txt', isPdf: false, text: '' },
    ]);
  });

  test('the answer keeps the order of the files', async () => {
    const out = await read([
      { name: 'one.pdf', data: b64(makePdf('BT (First) Tj ET')) },
      { name: 'two.pdf', data: b64(makePdf('BT (Second) Tj ET')) },
    ]);
    expect(out.results.map((r) => r.text)).toEqual(['First', 'Second']);
  });
});

describe('inflate budget (a deflate bomb cannot exhaust the worker)', () => {
  // 40 MB of zeros deflates to ~40 KB. The text sits after the zeros, so a stream read in full would show it.
  const bomb = (text) => Buffer.concat([Buffer.alloc(40 * 1024 * 1024, 0x20), Buffer.from(`\nBT (${text}) Tj ET`, 'latin1')]).toString('latin1');

  test('a stream that inflates past the per-file budget is not read', async () => {
    const pdf = makePdf(bomb('Hidden'), { flate: true });
    expect(pdf.length).toBeLessThan(1024 * 1024);
    const out = await read([{ name: 'bomb.pdf', data: b64(pdf) }]);
    expect(out).toEqual({ results: [{ name: 'bomb.pdf', isPdf: true, text: '' }] });
  }, 30000);

  test('the budget is per file across all its streams', async () => {
    const half = (text) => Buffer.concat([Buffer.alloc(20 * 1024 * 1024, 0x20), Buffer.from(`\nBT (${text}) Tj ET`, 'latin1')]).toString('latin1');
    const streams = [half('First'), half('Second')];
    const parts = streams.map((body) => {
      const payload = deflateSync(Buffer.from(body, 'latin1'));
      return Buffer.concat([Buffer.from(`<< /Length ${payload.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), payload, Buffer.from('\nendstream\n', 'latin1')]);
    });
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n', 'latin1'), ...parts, Buffer.from('%%EOF\n', 'latin1')]);
    const out = await read([{ name: 'two.pdf', data: b64(pdf) }]);
    expect(out.results[0].text).toBe('First');
  }, 30000);
});

describe('refusals (400, nothing read)', () => {
  test('the files list has 1 to 5 entries', async () => {
    await expect(read([])).rejects.toMatchObject({ status: 400 });
    await expect(read(undefined)).rejects.toMatchObject({ status: 400 });
    const six = Array.from({ length: MAX_FILES + 1 }, () => ({ name: 'a.pdf', data: b64(makePdf('BT (x) Tj ET')) }));
    await expect(read(six)).rejects.toMatchObject({ status: 400 });
  });

  test('a file name cut at 200 characters keeps an emoji whole (no lone surrogate)', async () => {
    const name = 'a'.repeat(199) + '\u{1F642}' + 'z';
    const out = await read([{ name, data: b64(makePdf('BT (x) Tj ET')) }]);
    const got = out.results[0].name;
    expect(got).toBe('a'.repeat(199) + '\u{1F642}');
    expect(Array.from(got).length).toBe(200);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(got)).toBe(false);
  });

  test('each file needs base64 data', async () => {
    await expect(read([{ name: 'a.pdf' }])).rejects.toMatchObject({ status: 400 });
    await expect(read([{ name: 'a.pdf', data: 'not base64 !!!' }])).rejects.toMatchObject({ status: 400 });
  });

  test('whitespace-only data counts as no data (400, not an empty 200)', async () => {
    await expect(read([{ name: 'w', data: '   ' }])).rejects.toMatchObject({ status: 400 });
    await expect(read([{ name: 'w', data: '\n\t ' }])).rejects.toMatchObject({ status: 400 });
  });

  test('a file over the per-file cap is refused', async () => {
    const big = Buffer.alloc(MAX_BYTES + 1, 0x41);
    await expect(read([{ name: 'big.pdf', data: b64(big) }])).rejects.toMatchObject({ status: 400 });
  });

  test('an unknown action is refused', async () => {
    await expect(call({ action: 'read_photo', args: {} })).rejects.toMatchObject({ status: 400 });
  });
});

describe('hostile PDFs finish in linear time (one file cannot stall the worker isolate)', () => {
  const timed = async (fn) => {
    const t = performance.now();
    const out = await fn();
    return { out, ms: performance.now() - t };
  };

  test('500 KB of unclosed "<<" answers under 1 s with empty text', async () => {
    const hostile = Buffer.from(`%PDF-1.4\n${'<<'.repeat(250000)}`, 'latin1');
    const { out, ms } = await timed(() => read([{ name: 'h.pdf', data: b64(hostile) }]));
    expect(out).toEqual({ results: [{ name: 'h.pdf', isPdf: true, text: '' }] });
    expect(ms).toBeLessThan(1000);
  }, 20000);

  test('a 650 KB uncompressed stream of "BT" with no "ET" answers under 1 s', async () => {
    const body = 'BT (a) Tj '.repeat(65000);
    const hostile = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\n`, 'latin1');
    const { out, ms } = await timed(() => read([{ name: 'bt.pdf', data: b64(hostile) }]));
    // With no ET anywhere the whole stream is one block (the existing fallback), so each (a) reads as 'a'.
    expect(out.results[0].text).toBe('a'.repeat(65000));
    expect(ms).toBeLessThan(1000);
  }, 20000);

  test('a stream whose dictionary has a nested /DecodeParms dictionary is still read', async () => {
    const payload = deflateSync(Buffer.from('BT (Nested dict) Tj ET', 'latin1'));
    const pdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + payload.length + ' /Filter /FlateDecode /DecodeParms << /Predictor 1 >> >>\nstream\n', 'latin1'),
      payload,
      Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
    expect(await read([{ name: 'p.pdf', data: b64(pdf) }])).toEqual({
      results: [{ name: 'p.pdf', isPdf: true, text: 'Nested dict' }],
    });
  });
});
