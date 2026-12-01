// Sec-MS-GEC v2 for Microsoft's read-aloud service (ADR 0111). Ported from msedge-tts (MIT), dist/SecMsGec.js:
// "<CS64 checksum>-<SHA-256>" of Edge's copyright line followed by the ticks and the public token. The ticks are
// rounded down to 5 minutes, so the value is the same for 300 seconds. Uses WebCrypto only (Workers and Bun).

const EDGE_COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.';
const SWAP_FIRST_WORD = { swappedWord: 0xef0569fb, swappedSum: 0x76f50f34, swappedProduct: 0xc3efea97 };
const SWAP_SECOND_WORD = { swappedWord: 0xc31713db, swappedSum: 0x1881ce3c, swappedProduct: 0x35bd1ec9 };
const MIX_FIRST_WORD = [0xcf98b111, 0x87085b9f, 0x12ceb96d, 0x257e1d83];
const MIX_SECOND_WORD = [0xa27416f5, 0xd38396ff, 0x7c932b89, 0xbfa49f69];

const swapHalves = (v) => ((v << 16) | (v >>> 16)) >>> 0;

function swapTerm(word, key, m) {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), m.swappedWord);
  const product = Math.imul(swapHalves(sum), m.swappedSum) >>> 0;
  return (Math.imul(swapHalves(product), m.swappedProduct) + product) >>> 0;
}

function swapAndMultiply(value, multipliers) {
  let v = value;
  for (const multiplier of multipliers) v = Math.imul(swapHalves(v), multiplier) >>> 0;
  return v;
}

// The message is read as little-endian 32-bit word pairs, zero-padded to a whole pair.
function cs64(message, digest) {
  const view = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const firstKey = (view.getUint32(0, true) | 1) >>> 0;
  const secondKey = (view.getUint32(4, true) | 1) >>> 0;
  const padded = new Uint8Array(Math.ceil(message.length / 8) * 8);
  padded.set(message);
  const words = new DataView(padded.buffer);
  let swapSum = 0;
  let lastSwap = 0;
  let mix = 0;
  let mixSum = 0;
  for (let offset = 0; offset < padded.length; offset += 8) {
    const firstWord = words.getUint32(offset, true);
    const secondWord = words.getUint32(offset + 4, true);
    const firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD);
    lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD);
    swapSum = (swapSum + firstSwap + lastSwap) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + firstWord, firstKey), MIX_FIRST_WORD);
    mixSum = (mixSum + mix) >>> 0;
    mix = swapAndMultiply(Math.imul(mix + secondWord, secondKey), MIX_SECOND_WORD);
    mixSum = (mixSum + mix) >>> 0;
  }
  const checksum = new Uint8Array(8);
  const out = new DataView(checksum.buffer);
  out.setUint32(0, lastSwap ^ mix, true);
  out.setUint32(4, swapSum ^ mixSum, true);
  return checksum;
}

const upperHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

export async function hashSecMsGecV2(ticksAndToken) {
  const message = new TextEncoder().encode(EDGE_COPYRIGHT + ticksAndToken);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', message));
  return `${upperHex(cs64(message, digest))}-${upperHex(digest)}`;
}

// The token for a moment (ms since epoch). Ticks are Windows file time, rounded down to 5 minutes.
export function secMsGec(now = Date.now()) {
  const ticks = Math.floor(now / 1000) + 11644473600;
  return hashSecMsGecV2(`${(ticks - (ticks % 300)) * 10000000}${TRUSTED_TOKEN}`);
}

// The public Edge read-aloud token (the same one every Edge browser sends; not a secret).
export const TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
