// base64url without padding, over raw bytes. Shared by app-token and vault.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytesToB64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlToBytes(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str) || str.length % 4 === 1) {
    throw new Error('invalid base64url');
  }
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function utf8ToB64url(text) {
  return bytesToB64url(encoder.encode(text));
}

export function b64urlToUtf8(str) {
  return decoder.decode(b64urlToBytes(str));
}

export function encodeUtf8(text) {
  return encoder.encode(text);
}
