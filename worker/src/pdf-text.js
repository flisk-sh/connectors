// PDF text extraction in pure JS (ADR 0111, ported from chat's src/ocr.js). Reads the embedded text of a PDF:
// literal and hex strings in BT...ET blocks, FlateDecode streams inflated with DecompressionStream.
// No text layer (a scan) gives ''. Not a PDF gives ''. A FlateDecode stream whose output would exceed MAX_INFLATED_BYTES
// per file is skipped as unreadable. Never throws on bad bytes; the adapter checks the input.

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (typeof input !== 'string' || !input) return new Uint8Array(0);
  try {
    const bin = atob(input.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

function decodeLatin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return s;
}

// Inflated output a single file may produce, across all its FlateDecode streams. A deflate bomb (a few KB that
// inflates to hundreds of MB) is cut off here, so it cannot exhaust the worker's memory or CPU.
export const MAX_INFLATED_BYTES = 32 * 1024 * 1024;

// Inflates one FlateDecode stream, reading it chunk by chunk. Returns the inflated bytes, or null when the stream
// is not readable: it is not valid deflate, or its output would pass `budget` bytes (no retry, the stream is skipped).
async function inflateFlate(bytes, budget) {
  if (typeof DecompressionStream === 'undefined') return null;
  for (const fmt of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(fmt);
      const w = ds.writable.getWriter();
      w.write(bytes).catch(() => {});
      w.close().catch(() => {});
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > budget) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out;
    } catch { /* try next format */ }
  }
  return null;
}

function unescapePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== '\\') { out += c; continue; }
    const n = raw[++i];
    if (n === undefined) break;
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === '\r') { if (raw[i + 1] === '\n') i++; }
    else if (n === '\n') { /* line continuation */ }
    else if (/[0-7]/.test(n)) {
      let oct = n;
      for (let k = 0; k < 2 && /[0-7]/.test(raw[i + 1] || ''); k++) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += n;
    }
  }
  return out;
}

function decodePdfHex(hex) {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
  if (!clean) return '';
  const even = clean.length % 2 ? clean + '0' : clean;
  if (/^feff/i.test(even) && even.length >= 8) {
    let out = '';
    for (let i = 4; i + 3 < even.length; i += 4) out += String.fromCharCode(parseInt(even.slice(i, i + 4), 16));
    return out;
  }
  let out = '';
  for (let i = 0; i < even.length; i += 2) {
    const code = parseInt(even.slice(i, i + 2), 16);
    if (code >= 32 || code === 9 || code === 10 || code === 13) out += String.fromCharCode(code);
  }
  return out;
}

// The BT ... ET blocks, in order. Linear: once a BT has no ET after it, no later BT has one either, so the scan
// stops. (A lazy /BT[\s\S]*?ET/ regex rescanned to the end of the stream for every BT: 3 MB of BT took minutes.)
function btBlocks(content) {
  const blocks = [];
  const bt = /\bBT\b/g;
  const et = /\bET\b/g;
  let m;
  while ((m = bt.exec(content)) !== null) {
    et.lastIndex = m.index + 2;
    const e = et.exec(content);
    if (!e) break;
    blocks.push(content.slice(m.index, e.index + 2));
    bt.lastIndex = e.index + 2;
  }
  return blocks.length ? blocks : [content];
}

const TJ_NUMBER_RE = /[+-]?(?:\d+\.?\d*|\.\d+)/y;

// Extracts readable text tokens from BT ... ET content stream blocks.
function textFromStream(content) {
  const lines = [];
  const blocks = btBlocks(content);
  for (const blk of blocks) {
    if (!/\b(?:Tj|TJ|['"])\b|\)\s*['"]/.test(blk)) continue;
    let cur = '';
    let noMoreGt = false;
    let inArray = false;
    for (let i = 0; i < blk.length; i++) {
      const ch = blk[i];
      if (ch === '[') {
        inArray = true;
      } else if (ch === ']') {
        inArray = false;
      } else if (inArray && (ch === '-' || ch === '.' || (ch >= '0' && ch <= '9'))) {
        // A kerning number inside a TJ array. Below -200 (thousandths of text space) it is a word space (TeX,
        // office exporters); a small one is glyph spacing and adds nothing.
        TJ_NUMBER_RE.lastIndex = i;
        const num = TJ_NUMBER_RE.exec(blk);
        if (num) {
          if (parseFloat(num[0]) < -200 && cur && !/\s$/.test(cur)) cur += ' ';
          i = TJ_NUMBER_RE.lastIndex - 1;
        }
      } else if (ch === '(') {
        let depth = 1, raw = '';
        for (i++; i < blk.length && depth > 0; i++) {
          const c = blk[i];
          if (c === '\\') { raw += c + (blk[i + 1] || ''); i++; continue; }
          if (c === '(') depth++;
          else if (c === ')' && --depth === 0) break;
          raw += c;
        }
        cur += unescapePdfLiteral(raw);
      } else if (ch === '<' && blk[i + 1] !== '<' && !noMoreGt) {
        const end = blk.indexOf('>', i + 1);
        if (end < 0) noMoreGt = true;
        else {
          cur += decodePdfHex(blk.slice(i + 1, end));
          i = end;
        }
      } else if ((ch === 'T' && (blk[i + 1] === 'd' || blk[i + 1] === 'D' || blk[i + 1] === '*')) || (ch === '\n' && cur)) {
        if (cur.trim()) { lines.push(cur.trim()); cur = ''; }
      }
    }
    if (cur.trim()) lines.push(cur.trim());
  }
  return lines.join('\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

// Finds each `<< dict >> stream ... endstream` in one linear pass. A stack pairs every `>>` with its `<<`, so nested
// dictionaries (/DecodeParms << ... >>) work, and an unclosed `<<` costs nothing more than a stack entry. (A regex
// that scanned forward from every `<<` to the next `>>stream` was quadratic: 400 KB of `<<` took 25 s.)
const DICT_TOKEN_RE = /<<|>>/g;
const STREAM_HEAD_RE = /\s*stream\r?\n/y;

// Where a stream's data ends, as candidate end offsets to try in order. The EOL before `endstream` is not data, but
// a data byte can be 0x0D or 0x0A, so trimming the EOL can cut data. The direct integer /Length is exact when the
// bytes there are followed by `endstream`; otherwise the EOL trims (CRLF, then LF) are tried, then the whole gap.
const LENGTH_RE = /\/Length\s+(\d+)(?!\s+\d+\s+R)/;
const ENDSTREAM_RE = /\s*endstream/y;

function streamEnds(raw, dict, bodyStart, endAt) {
  const ends = [];
  const len = LENGTH_RE.exec(dict);
  if (len) {
    const exact = bodyStart + Number(len[1]);
    ENDSTREAM_RE.lastIndex = exact;
    if (exact <= endAt && ENDSTREAM_RE.test(raw)) ends.push(exact);
  }
  if (raw[endAt - 1] === '\n' && raw[endAt - 2] === '\r') ends.push(Math.max(bodyStart, endAt - 2));
  if (raw[endAt - 1] === '\n' || raw[endAt - 1] === '\r') ends.push(Math.max(bodyStart, endAt - 1));
  ends.push(endAt);
  return [...new Set(ends)];
}

export async function extractPdfText(input) {
  const bytes = toBytes(input);
  if (!bytes.length) return '';
  const raw = decodeLatin1(bytes);
  if (!raw.startsWith('%PDF-')) return '';
  const parts = [];
  let budget = MAX_INFLATED_BYTES;
  const open = [];
  const tokens = new RegExp(DICT_TOKEN_RE.source, 'g');
  const head = new RegExp(STREAM_HEAD_RE.source, 'y');
  let m;
  while ((m = tokens.exec(raw)) !== null) {
    if (m[0] === '<<') { open.push(m.index); continue; }
    const start = open.pop();
    if (start === undefined) continue;
    head.lastIndex = tokens.lastIndex;
    if (!head.test(raw)) continue;
    const dict = raw.slice(start + 2, m.index);
    const bodyStart = head.lastIndex;
    const endAt = raw.indexOf('endstream', bodyStart);
    if (endAt < 0) break;
    tokens.lastIndex = endAt + 'endstream'.length;
    open.length = 0;
    const isFlate = /\/FlateDecode\b/.test(dict);
    const ends = streamEnds(raw, dict, bodyStart, endAt);
    let textStream = raw.slice(bodyStart, ends[0]);
    if (isFlate) {
      let inflated = null;
      for (const end of ends) {
        inflated = await inflateFlate(bytes.subarray(bodyStart, end), budget);
        if (inflated) break;
      }
      if (!inflated) continue;
      budget -= inflated.length;
      textStream = decodeLatin1(inflated);
    }
    const extracted = textFromStream(textStream);
    if (extracted) parts.push(extracted);
  }
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}
