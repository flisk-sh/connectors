// OCR (ADR 0111): embedded text from PDFs, pure JS (pdf-text.js, ported from chat's src/ocr.js). No AI call here:
// photo OCR needs the Workers AI binding and stays in chat (see connectors/ocr.json note).
// Action: read_text {files: [{name, data}]} where data is base64. Answers one entry per file, in order:
//   {name, isPdf, text}. A scan with no text layer gives text ''. A file that is not a PDF is reported with isPdf false.
// Refusals (400): not a list of 1 to 5 files, a file with no data or bad base64, a file over 700 KB.
// The 700 KB cap is on the file as sent: a call's args are capped at 1 MB (MAX_ARGS_BYTES below, the request body cap). Inflated FlateDecode output is capped per file too (MAX_INFLATED_BYTES in pdf-text.js).
import { extractPdfText } from '../pdf-text.js';

export const MAX_FILES = 5;
export const MAX_BYTES = 700 * 1024;
// The gateway's args cap for read_text: up to 1 MB of base64 files in one call, the same as the request body cap.
export const MAX_ARGS_BYTES = { read_text: 1024 * 1024 };

const badInput = (message) => Object.assign(new Error(message), { status: 400 });

export function fromBase64(data) {
  let bin;
  try {
    bin = atob(data.replace(/\s+/g, ''));
  } catch {
    throw badInput('file data must be base64');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const isPdfBytes = (bytes) => bytes.length >= 5 && String.fromCharCode(...bytes.subarray(0, 5)) === '%PDF-';

export async function readText(args) {
  const files = Array.isArray(args.files) ? args.files : null;
  if (!files || files.length < 1 || files.length > MAX_FILES) throw badInput(`files must be a list of 1 to ${MAX_FILES} PDFs`);
  const out = [];
  for (const f of files) {
    if (!f || typeof f !== 'object' || typeof f.data !== 'string' || !f.data.replace(/\s+/g, '')) throw badInput('each file needs data (base64)');
    const bytes = fromBase64(f.data);
    if (bytes.length > MAX_BYTES) throw badInput('each file is at most 700 KB');
    // Cut by code points, not UTF-16 units: a slice at 200 units can split an emoji and leave a lone surrogate.
    const name = typeof f.name === 'string' ? Array.from(f.name).slice(0, 200).join('') : '';
    const isPdf = isPdfBytes(bytes);
    out.push({ name, isPdf, text: isPdf ? await extractPdfText(bytes) : '' });
  }
  return { results: out };
}

// The gateway calls this. Only read_text exists; anything else is refused.
export async function call({ action, args }) {
  if (action !== 'read_text') throw badInput(`unknown ocr action: ${action}`);
  return readText(args && typeof args === 'object' ? args : {});
}
