// A test signing key for the calls to fleet, set the way flisk-sh/secrets sets the real one (FS1_KEY_<time>).
// fleetClaims() checks a call the way fleet does and returns what the token says.
import { verifyServiceJwt } from '../src/service-jwt.js';
import { ROUTES } from '../src/adapters/fleet-computers.js';
import { pair } from './signing-key.js';

export const KID = '202612210923';
const key = await pair();
export const FLEET_KEY_ENV = { [`FS1_KEY_${KID}`]: key.priv };

const RULES = { actions: Object.keys(ROUTES).filter((a) => a !== 'providers'), why: ['approved', 'cleanup'] };
export const fleetClaims = (headers, action, aud = 'https://fleet.flisk.si') =>
  verifyServiceJwt(String(headers.authorization).replace('Bearer ', ''), { callers: { connectors: { ...RULES, keys: { [KID]: key.pub } } }, aud, action, now: Date.now() / 1000 });
