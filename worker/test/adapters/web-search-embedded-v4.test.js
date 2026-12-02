// An IPv6 answer that carries a private IPv4 (mapped, compatible, NAT64 or 6to4) is refused like the IPv4 itself.
import { describe, expect, test } from 'bun:test';
import { isPrivateAddress, read } from '../../src/adapters/web-search.js';

// Private IPv4 addresses written inside IPv6 in every hex spelling the guard has to read.
const embeddedPrivate = [
  '::ffff:7f00:1', // IPv4-mapped 127.0.0.1
  '::ffff:127.0.0.1', // IPv4-mapped, dotted
  '::ffff:0:7f00:1', // IPv4-translated 127.0.0.1
  '0:0:0:0:0:ffff:7f00:1', // IPv4-mapped, long form
  '::ffff:a9fe:a9fe', // IPv4-mapped 169.254.169.254 (cloud metadata)
  '64:ff9b::7f00:1', // NAT64 127.0.0.1
  '64:ff9b::a9fe:a9fe', // NAT64 169.254.169.254
  '2002:7f00:1::', // 6to4 127.0.0.1
  '::7f00:1', // IPv4-compatible 127.0.0.1
  '::a9fe:a9fe', // IPv4-compatible 169.254.169.254
  '::ffff:10.0.0.5', // IPv4-mapped 10.0.0.5
];

// Public IPv4 addresses inside the same forms stay reachable (93.184.216.34).
const embeddedPublic = [
  '::ffff:5db8:d822',
  '64:ff9b::5db8:d822',
  '2002:5db8:d822::',
];

describe('IPv6 literals that carry a private IPv4 are private', () => {
  for (const ip of embeddedPrivate) {
    test(`${ip} is refused`, () => {
      expect(isPrivateAddress(ip)).toBe(true);
    });
  }

  test('a multicast address (ff02::1) is refused', () => {
    expect(isPrivateAddress('ff02::1')).toBe(true);
  });

  for (const ip of embeddedPublic) {
    test(`${ip} carrying a public IPv4 is allowed`, () => {
      expect(isPrivateAddress(ip)).toBe(false);
    });
  }

  test('a plain public IPv6 address is allowed', () => {
    expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
  });
});

describe('read refuses a public-looking name whose DNS answer is an embedded private IPv4', () => {
  for (const ip of embeddedPrivate) {
    test(`${ip} is refused without fetching`, async () => {
      let fetched = 0;
      const fetch = async () => {
        fetched++;
        return new Response('<rss><item><title>T</title></item></rss>');
      };
      await expect(read({ url: 'https://attacker.example/feed' }, { fetch, resolve: async () => [ip] })).rejects.toThrow(/only public http\(s\) addresses/);
      expect(fetched).toBe(0);
    });
  }
});
