// Flisk Pages (ADR 0178): the two tools of pages.flisk.si/mcp that only read. Publishing answers with a key that is shown once,
// and a change that waits for a yes does not return its answer, so publishing stays on the Pages server itself.
import { toolAnswer } from '../flisk-mcp.js';

const badInput = (message) => Object.assign(new Error(message), { status: 400 });
const text = (v) => (typeof v === 'string' ? v : '');

export async function call({ action, args, env, fetch }) {
  const to = { binding: env?.PAGES_MCP, fetch, base: 'https://pages.flisk.si', timeoutMs: 20_000 };
  if (action === 'how_to') return toolAnswer({ ...to, tool: 'how_to_put_page_online', args: {} });
  if (action !== 'check_page') throw badInput(`unknown pages action: ${action}`);
  const [content, name] = [text(args?.content), text(args?.name).trim()];
  if (!content || !name) throw badInput('content and name are needed: the text of the file and its file name, like index.html');
  return toolAnswer({ ...to, tool: 'check_page', args: { content, name } });
}
