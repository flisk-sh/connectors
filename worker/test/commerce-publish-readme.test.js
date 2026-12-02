// The worker README is the caller's contract. Its commerce publish section must name the status the gateway really answers
// for an approved product_publish or product_update: 501 not_wired with the thor_write_api_unconfirmed message (see gateway-status.test.js).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const README = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8');
const section = README.slice(README.indexOf('## Commerce publish stubs'), README.indexOf('## App token'));

describe('worker/README.md commerce publish stubs', () => {
  test('the approve answer is documented as 501 not_wired with thor_write_api_unconfirmed', () => {
    expect(section).toContain('`POST /api/pending/<id>/approve`: 501 `{"error": "not_wired", "message": "thor_write_api_unconfirmed"}`');
  });

  test('the section does not claim the approve answer is 502 upstream', () => {
    expect(section).not.toContain('502 `{"error": "upstream", "message": "thor_write_api_unconfirmed"}`');
    expect(section).not.toContain('maps an adapter error that is not 400 or 401 to 502');
  });
});
