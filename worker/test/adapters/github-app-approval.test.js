// The approval line (ADR 0110) that the gateway stores on a pending post_pr_review or post_pr_comment. Pure: no fetch.
// A bad request throws 400 here, so the gateway answers 400 and never parks a row that can never run.
import { describe, expect, test } from 'bun:test';
import { approvalSummary } from '../../src/adapters/github-app.js';

const GOOD = { installation: 1, repo: 'owner/repo', number: 1, body: 'x' };

describe('approvalSummary for post_pr_comment', () => {
  test('names the repository, the pull request and the body size', () => {
    const line = approvalSummary('post_pr_comment', GOOD);
    expect(line).toContain('owner/repo');
    expect(line).toContain('#1');
    expect(line).toContain('1 UTF-16 code units');
  });

  test('refuses a repo that is not owner/repo with 400, before anything is parked', () => {
    try {
      approvalSummary('post_pr_comment', { ...GOOD, repo: 'not a repo' });
      throw new Error('expected a 400');
    } catch (err) {
      expect(err.status).toBe(400);
      expect(err.message).toBe('repo must be owner/repo');
    }
  });

  test('reports the body size in UTF-16 code units, not characters, so an emoji counts as 2', () => {
    // 'Гарний PR, дякую 🙏 — перевірте тест.' is 37 UTF-16 units but 36 code points.
    const body = 'Гарний PR, дякую 🙏 — перевірте тест.';
    const line = approvalSummary('post_pr_comment', { ...GOOD, body });
    expect(body.length).toBe(37);
    expect(line).toContain('37 UTF-16 code units');
    expect(line).not.toContain('characters');
  });

  test('refuses an empty body with 400', () => {
    try {
      approvalSummary('post_pr_comment', { ...GOOD, body: '   ' });
      throw new Error('expected a 400');
    } catch (err) {
      expect(err.status).toBe(400);
    }
  });

  test('refuses a body over 65536 characters with 400', () => {
    try {
      approvalSummary('post_pr_comment', { ...GOOD, body: 'x'.repeat(65537) });
      throw new Error('expected a 400');
    } catch (err) {
      expect(err.status).toBe(400);
    }
  });
});

describe('approvalSummary for post_pr_review', () => {
  test('names the event, the repository and the pull request', () => {
    const line = approvalSummary('post_pr_review', { ...GOOD, event: 'APPROVE' });
    expect(line).toContain('APPROVE review');
    expect(line).toContain('owner/repo');
    expect(line).toContain('#1');
  });

  test('refuses an event outside COMMENT, APPROVE, REQUEST_CHANGES with 400', () => {
    try {
      approvalSummary('post_pr_review', { ...GOOD, event: 'MERGE' });
      throw new Error('expected a 400');
    } catch (err) {
      expect(err.status).toBe(400);
      expect(err.message).toContain('event must be one of');
    }
  });

  test('refuses a bad installation or number with 400', () => {
    for (const bad of [{ installation: 0 }, { number: 0 }, { number: 'abc' }]) {
      try {
        approvalSummary('post_pr_review', { ...GOOD, event: 'COMMENT', ...bad });
        throw new Error('expected a 400');
      } catch (err) {
        expect(err.status).toBe(400);
      }
    }
  });
});

describe('approvalSummary for other actions', () => {
  test('returns null so the catalog summary is used', () => {
    expect(approvalSummary('get_pr_diff', GOOD)).toBeNull();
  });
});

describe('normalizeArgs for post_pr_review and post_pr_comment', () => {
  test('stores the integers that run: padded installation and zero-padded number', async () => {
    const { normalizeArgs } = await import('../../src/adapters/github-app.js');
    const out = normalizeArgs('post_pr_review', { ...GOOD, event: 'COMMENT', installation: ' 12 ', number: '0007' });
    expect(out.installation).toBe(12);
    expect(out.number).toBe(7);
  });

  test('normalizes the comment path the same way', async () => {
    const { normalizeArgs } = await import('../../src/adapters/github-app.js');
    const out = normalizeArgs('post_pr_comment', { ...GOOD, installation: '3', number: ' 42' });
    expect(out.installation).toBe(3);
    expect(out.number).toBe(42);
  });

  test('one bound for the number and the installation in both forms: 999999999 passes, 1000000000 is 400 in both', async () => {
    const { normalizeArgs } = await import('../../src/adapters/github-app.js');
    expect(normalizeArgs('post_pr_review', { ...GOOD, event: 'COMMENT', number: 999999999 }).number).toBe(999999999);
    expect(normalizeArgs('post_pr_review', { ...GOOD, event: 'COMMENT', number: '999999999' }).number).toBe(999999999);
    for (const v of [1000000000, '1000000000']) {
      try {
        normalizeArgs('post_pr_review', { ...GOOD, event: 'COMMENT', number: v });
        throw new Error('expected a 400');
      } catch (err) {
        expect(err.status).toBe(400);
      }
    }
  });

  test('other actions return the args unchanged', async () => {
    const { normalizeArgs } = await import('../../src/adapters/github-app.js');
    expect(normalizeArgs('get_pr_diff', GOOD)).toEqual(GOOD);
  });
});
