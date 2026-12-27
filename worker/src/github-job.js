// Which GitHub Actions job is calling (ADR 0167, in the way of ADR 0150). GitHub signs a short token for a job that asks for one,
// so no secret is shared. A token is accepted only when every fact below is the expected one: GitHub signs tokens for every
// repository in the world. A refusal never says which fact was wrong.
import { createLocalJWKSet, jwtVerify } from 'jose';

const ISSUER = 'https://token.actions.githubusercontent.com';
const MAX_AGE_SECONDS = 600;
const SLACK_SECONDS = 60;

export class JobCheckUnavailable extends Error {}

/**
 * The claims of the job's token, or null. `job` holds the claims that must be equal. When GitHub's keys cannot be read nobody is let
 * in either, but that is JobCheckUnavailable: a job that waits must be able to tell "not now" from "no".
 */
export async function jobClaims(req, { deps, audience, job }) {
  const header = req.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  let keys;
  try {
    // Only a good answer is kept, and not for long, so that a new key of GitHub is seen soon.
    const res = await deps.fetch(`${ISSUER}/.well-known/jwks`, { cf: { cacheTtlByStatus: { '200-299': 300, '300-599': -1 } }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new JobCheckUnavailable();
    keys = createLocalJWKSet(await res.json());
  } catch {
    throw new JobCheckUnavailable();
  }
  try {
    const { payload } = await jwtVerify(header.slice(7).trim(), keys, {
      algorithms: ['RS256'],
      issuer: ISSUER,
      audience,
      clockTolerance: SLACK_SECONDS,
      maxTokenAge: MAX_AGE_SECONDS,
      requiredClaims: ['exp', 'nbf', 'iat', 'run_id', 'run_attempt', ...Object.keys(job)],
      currentDate: new Date(deps.now() * 1000),
    });
    return Object.entries(job).every(([name, value]) => payload[name] === value) ? payload : null;
  } catch {
    return null;
  }
}
