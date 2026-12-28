// The ethics gate (ADR 0174): the list and the check, for agents and Chat. No network: the list is part of this Worker.
// Our sites read the list at /ethics/rules.json and check by themselves with client/ethics.js.
import { judge } from '../../../client/ethics.js';
import rules from '../../../ethics/rules.json';

const MAX_PLACES = 50;
const MAX_LENGTH = 2048;
const badInput = (message) => Object.assign(new Error(message), { status: 400 });

export async function call({ action, args }) {
  if (action === 'rules') return rules;
  if (action !== 'check') throw badInput(`unknown ethics action: ${action}`);
  const places = typeof args?.places === 'string' ? [args.places] : args?.places;
  if (!Array.isArray(places) || !places.length || places.length > MAX_PLACES) throw badInput(`places must be a list of 1 to ${MAX_PLACES}`);
  if (places.some((p) => typeof p !== 'string' || !p.trim() || p.length > MAX_LENGTH)) throw badInput(`each place must be text of 1 to ${MAX_LENGTH} characters`);
  return { answers: places.map((place) => ({ place, answer: judge(place, rules) })) };
}
