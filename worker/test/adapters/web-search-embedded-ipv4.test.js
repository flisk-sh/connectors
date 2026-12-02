// An IPv6 address that carries an IPv4 address (IPv4-mapped, NAT64, 6to4) is refused by the web-search read guard,
// in both its dotted and its hex spelling. A public-looking name whose AAAA answer is one of these is a private target.
import { describe, expect, test } from 'bun:test';
import { isPrivateAddress } from '../../src/adapters/web-search.js';

describe('isPrivateAddress refuses IPv6 addresses that embed IPv4', () => {
  test('hex-spelled IPv4-mapped loopback and private addresses are private', () => {
    for (const ip of ['::ffff:7f00:1', '::ffff:0a00:1', '::FFFF:7F00:1']) expect(isPrivateAddress(ip)).toBe(true);
  });

  test('NAT64 and 6to4 embeddings are private', () => {
    for (const ip of ['64:ff9b::7f00:1', '64:ff9b::a00:1', '2002:7f00:1::1']) expect(isPrivateAddress(ip)).toBe(true);
  });

  test('the dotted IPv4-mapped spelling is still refused', () => {
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
  });

  test('ordinary public IPv6 addresses are still allowed', () => {
    for (const ip of ['2606:4700::1111', '2001:4860:4860::8888']) expect(isPrivateAddress(ip)).toBe(false);
  });
});
