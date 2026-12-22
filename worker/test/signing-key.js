// A fresh Ed25519 key pair for tests: the private key (PKCS#8) and the public key (raw), both b64url.
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
export async function pair() {
  const p = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  return { priv: b64u(await crypto.subtle.exportKey('pkcs8', p.privateKey)), pub: b64u(await crypto.subtle.exportKey('raw', p.publicKey)) };
}
