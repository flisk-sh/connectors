// Regression: a FlateDecode stream whose compressed bytes end in 0x0D (or 0x0A) must still inflate. The EOL before
// `endstream` is not part of the stream data, but the bytes before it may be: trimming them blindly cut the data.
import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { call } from '../../src/adapters/ocr.js';

// Finds a content string whose deflate output ends in `lastByte`. Deterministic: zlib output is fixed for an input.
function deflateEndingIn(lastByte) {
  for (let pad = 0; pad < 4096; pad++) {
    const data = Buffer.from(`BT <48656C6C6F> Tj ET%${pad}\n`, 'latin1');
    const out = deflateSync(data);
    if (out[out.length - 1] === lastByte) return out;
  }
  throw new Error('no deflate output ends in the byte');
}

function pdfWithFlate(payload, eol) {
  const dict = `<< /Length ${payload.length} /Filter /FlateDecode >>`;
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n4 0 obj\n', 'latin1'),
    Buffer.from(`${dict} stream\n`, 'latin1'),
    payload,
    Buffer.from(`${eol}endstream endobj\n%%EOF`, 'latin1'),
  ]);
}

const read = (pdf) => call({ action: 'read_text', args: { files: [{ name: 'x.pdf', data: Buffer.from(pdf).toString('base64') }] } });

describe('PDF flate stream ending in a CR or LF byte', () => {
  test('a stream whose last data byte is 0x0D, with a LF EOL, still yields its text', async () => {
    const out = await read(pdfWithFlate(deflateEndingIn(0x0d), '\n'));
    expect(out.results[0].text).toBe('Hello');
  });

  test('a stream whose last data byte is 0x0A, with a LF EOL, still yields its text', async () => {
    const out = await read(pdfWithFlate(deflateEndingIn(0x0a), '\n'));
    expect(out.results[0].text).toBe('Hello');
  });

  test('a stream with a CRLF EOL before endstream still yields its text', async () => {
    const out = await read(pdfWithFlate(deflateEndingIn(0x0d), '\r\n'));
    expect(out.results[0].text).toBe('Hello');
  });
});
