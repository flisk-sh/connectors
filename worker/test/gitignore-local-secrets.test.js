// Local-run secrets and state must never be committed: wrangler reads worker/.dev.vars for local secrets
// and writes .wrangler-state/ with --persist-to. Both must be ignored by git in a fresh checkout.
import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const WORKER_DIR = fileURLToPath(new URL('..', import.meta.url));

function isIgnored(path) {
  const result = Bun.spawnSync(['git', 'check-ignore', '-q', '--no-index', path], {
    cwd: WORKER_DIR,
    stdout: 'ignore',
    stderr: 'ignore',
  });
  return result.exitCode === 0;
}

describe('worker local run files are gitignored', () => {
  test('worker/.dev.vars is ignored (holds local secrets)', () => {
    expect(isIgnored('.dev.vars')).toBe(true);
  });

  test('worker/.wrangler-state/ is ignored (wrangler local persistence)', () => {
    expect(isIgnored('.wrangler-state/')).toBe(true);
    expect(isIgnored('.wrangler-state/v3/d1/state.sqlite')).toBe(true);
  });
});
