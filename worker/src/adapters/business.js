// Flisk Business (ADR 0178): the two tools of business.flisk.si/mcp. Both only read.
import { toolAnswer } from '../flisk-mcp.js';

const TOOLS = { look_at_site: 20_000, customer_plan: 100_000 };
const badInput = (message) => Object.assign(new Error(message), { status: 400 });

export async function call({ action, args, env, fetch }) {
  if (!Object.hasOwn(TOOLS, action)) throw badInput(`unknown business action: ${action}`);
  const site = typeof args?.site === 'string' ? args.site.trim() : '';
  if (!site || site.length > 300) throw badInput('site must be a website, like example.com');
  return toolAnswer({ binding: env?.BUSINESS, fetch, base: 'https://business.flisk.si', tool: action, args: { site }, timeoutMs: TOOLS[action] });
}
