// Release gates for ONE connector: ocr (ADR 0111). Run from worker/: bun gates/ocr.gate.mjs
// Each level prints PASS, FAIL or NOT RUN with the reason. A level that cannot run is never counted as green, and the exit code is
// non-zero when any level FAILED. ocr has no upstream: the PDF text is read in the worker (src/pdf-text.js), so the "live" levels run
// in process against real PDF bytes built here and never touch the network (no Cloudflare 429 risk).
//
//  G0 catalog        ocr.json lists exactly read_text (access read), and the adapter has its branch
//  G1 stub tests     the ocr unit tests ran (more than zero) and pass
//  G2 answer shape   the real call() answers { results: [{ name, isPdf, text }] }, one entry per file, in order
//  G3 answers right  a PDF built here reads back "Hello gate" (FlateDecode and plain), a scan with no text layer gives '', a
//                    non-PDF is reported with isPdf false, a name is cut at 200 characters, the 700 KB cap is exact, 5 bad inputs
//                    answer 400, and the real gateway returns the text and refuses a file over 700 KB with 400
//  G4a gateway       the real gateway refuses no token, a garbage token and a tampered token (401) and an unknown action (404)
//  G4b approval      ocr has no write or spend action, so this level is NOT RUN by itself
//  G5 canary         a broken adapter (every text one character short) fails G3
//  G6 production     connectors.flisk.si refuses a call without a token with 401
//  G7 prod authed    a signed app call to production returns "Hello gate" (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat        chat answers an OCR question through the gateway (CONNECTORS_GATEWAY is off today: NOT RUN)
import { deflateSync } from 'node:zlib';
import { call as ocrCall, MAX_BYTES, MAX_FILES } from '../src/adapters/ocr.js';
import { appAuth, harness } from '../test/support.js';
import {
  approvalLevel,
  catalog,
  catalogLevel,
  gatewayAuthLevel,
  inChatLevel,
  live,
  level,
  ok,
  productionAuthedLevel,
  productionLevel,
  report,
  stubTestsLevel,
} from './lib.mjs';

const b64 = (buf) => Buffer.from(buf).toString('base64');

// A one-page PDF whose content stream carries `text`. compressed: the stream is FlateDecode (zlib), as most real PDFs are.
function pdfWithText(text, { compressed = false } = {}) {
  let stream = Buffer.from(`BT /F1 12 Tf 72 712 Td (${text}) Tj ET`, 'latin1');
  let filter = '';
  if (compressed) {
    stream = deflateSync(stream);
    filter = ' /Filter /FlateDecode';
  }
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${stream.length}${filter} >>\nstream\n`, 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
  ]);
}

// A PDF with no text layer at all (a scan): an empty stream.
const scanPdf = () => Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n%%EOF\n', 'latin1');

// A PDF of exactly `size` bytes, padded with spaces, with no text in it. Used for the size cap.
const pdfOfSize = (size) => Buffer.concat([Buffer.from('%PDF-1.4\n', 'latin1'), Buffer.alloc(size - 9, 0x20)]);

const helloFile = () => ({ name: 'hello.pdf', data: b64(pdfWithText('Hello gate', { compressed: true })) });

// The shape the adapter promises: { results: [{ name, isPdf, text }] }, one per file, in file order.
async function shapeChecks(call) {
  const r = await call({
    action: 'read_text',
    args: { files: [helloFile(), { name: 'notes.txt', data: b64(Buffer.from('plain words')) }] },
  });
  ok(r && Array.isArray(r.results) && r.results.length === 2, `2 files answered ${r && r.results ? r.results.length : 'no'} results`);
  for (const x of r.results) {
    ok(JSON.stringify(Object.keys(x).sort((a, b) => a.localeCompare(b))) === '["isPdf","name","text"]', `a result has the keys ${Object.keys(x)}, wanted name, isPdf, text`);
    ok(typeof x.name === 'string' && typeof x.isPdf === 'boolean' && typeof x.text === 'string', 'a result field has the wrong type');
  }
  ok(r.results[0].name === 'hello.pdf' && r.results[1].name === 'notes.txt', 'the results are not in file order');
}

// Real PDFs read back their text; the rules around them hold. call is the adapter (or a sabotaged copy in the canary).
async function answerChecks(call) {
  const files = [
    { name: 'a.pdf', data: b64(pdfWithText('Hello gate', { compressed: true })) },
    { name: 'scan.pdf', data: b64(scanPdf()) },
    { name: 'c.pdf', data: b64(pdfWithText('Second file', { compressed: false })) },
    { name: 'notes.txt', data: b64(Buffer.from('plain words')) },
  ];
  const r = await call({ action: 'read_text', args: { files } });
  const got = r.results.map((x) => [x.name, x.isPdf, x.text]);
  const want = [
    ['a.pdf', true, 'Hello gate'],
    ['scan.pdf', true, ''],
    ['c.pdf', true, 'Second file'],
    ['notes.txt', false, ''],
  ];
  ok(JSON.stringify(got) === JSON.stringify(want), `read back ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

  // A name is cut at 200 characters by code point, so an emoji is never split into a lone surrogate.
  const long = await call({ action: 'read_text', args: { files: [{ name: '😀'.repeat(250), data: b64(pdfWithText('Hello gate')) }] } });
  ok(long.results[0].name === '😀'.repeat(200), `a 250-emoji name came back as ${Array.from(long.results[0].name).length} characters, wanted 200`);

  // The size cap is exact: 700 KB is read, one byte more is refused.
  const atCap = await call({ action: 'read_text', args: { files: [{ name: 'cap.pdf', data: b64(pdfOfSize(MAX_BYTES)) }] } });
  ok(atCap.results.length === 1, 'a file of exactly 700 KB was not read');
  const overCap = await call({ action: 'read_text', args: { files: [{ name: 'over.pdf', data: b64(pdfOfSize(MAX_BYTES + 1)) }] } }).then(
    () => 'accepted',
    (e) => e.status,
  );
  ok(overCap === 400, `a file one byte over 700 KB answered ${overCap}, wanted 400`);

  // Five bad inputs answer 400, none of them a guess.
  const six = Array.from({ length: MAX_FILES + 1 }, (_, i) => ({ name: `${i}.txt`, data: b64(Buffer.from('x')) }));
  const bad = [
    ['no files', { files: [] }],
    ['six files', { files: six }],
    ['data is not base64', { files: [{ name: 'a.pdf', data: 'not base64!' }] }],
    ['a file with no data', { files: [{ name: 'a.pdf' }] }],
    ['a file over 700 KB', { files: [{ name: 'big.pdf', data: b64(pdfOfSize(MAX_BYTES + 1)) }] }],
  ];
  for (const [what, args] of bad) {
    let status = 0;
    await call({ action: 'read_text', args }).catch((e) => {
      status = e.status;
    });
    ok(status === 400, `${what} answered ${status}, wanted 400`);
  }
}

// The real gateway in process, the real adapter, no upstream: the text comes back through the gateway and a 700 KB file is refused.
async function gatewayChecks() {
  let upstream = 0;
  const h = harness({
    catalog: catalog(),
    fetch: async () => {
      upstream += 1;
      return new Response('{}', { status: 200 });
    },
  });
  const read = await appAuth(['read']);
  const ip = { 'cf-connecting-ip': '198.51.100.50' };
  const res = await h.post('/api/call', { connector: 'ocr', action: 'read_text', args: { files: [helloFile()] } }, { auth: read, headers: ip });
  ok(res.status === 200, `read-scope call answered ${res.status}`);
  const got = (await res.json()).result.data.results;
  ok(got.length === 1 && got[0].text === 'Hello gate', `the gateway answered ${JSON.stringify(got)}`);
  const big = await h.post(
    '/api/call',
    { connector: 'ocr', action: 'read_text', args: { files: [{ name: 'big.pdf', data: b64(pdfOfSize(MAX_BYTES + 1)) }] } },
    { auth: read, headers: ip },
  );
  ok(big.status === 400, `a file over 700 KB through the gateway answered ${big.status}, wanted 400`);
  ok(upstream === 0, `${upstream} upstream calls were made: ocr must make none`);
}

// ---- G0
await catalogLevel('ocr', ['read_text']);

// ---- G1
await stubTestsLevel(['test/adapters/ocr.test.js', 'test/adapters/ocr-eol.test.js', 'test/ocr-pdf-size.test.js']);

// ---- G2 (no upstream: the worker's own answer is the contract)
await level('G2', 'answer shape', () =>
  live(async () => {
    await shapeChecks(ocrCall);
    return { note: '{ results: [{ name, isPdf, text }] } per file, in order' };
  }),
);

// ---- G3
await level('G3', 'answers are right, the cap and bad inputs refused, through the gateway too', () =>
  live(async () => {
    await answerChecks(ocrCall);
    await gatewayChecks();
    return { note: 'Hello gate read back (FlateDecode and plain), scan gives empty, non-PDF reported, 200-char name, exact 700 KB cap, 5 bad inputs 400, gateway text and 400 over cap' };
  }),
);

// ---- G4a
const callBody = { connector: 'ocr', action: 'read_text', args: { files: [helloFile()] } };
await gatewayAuthLevel(callBody);

// ---- G4b
await approvalLevel('ocr', {});

// ---- G5 canary: a plausible-but-wrong adapter (every text one character short) must fail the same checks
await level('G5', 'canary: a broken adapter fails the gates', async () => {
  const shortText = async (a) => {
    const r = await ocrCall(a);
    return a.action === 'read_text' && r && Array.isArray(r.results) ? { results: r.results.map((x) => ({ ...x, text: x.text.slice(0, -1) })) } : r;
  };
  let caught = false;
  await answerChecks(shortText).catch(() => {
    caught = true;
  });
  ok(caught, 'a text one character short was NOT caught: the gates cannot fail');
  return { note: 'a text one character short was caught' };
});

// ---- G6
await productionLevel(callBody);

// ---- G7
await productionAuthedLevel(
  callBody,
  (status, text) => {
    ok(status === 200, `production answered ${status}`);
    ok(/Hello gate/.test(text), 'production answer does not contain "Hello gate"');
  },
  'proves the ocr adapter runs in production',
);

// ---- G8
await inChatLevel();

report('ocr');
