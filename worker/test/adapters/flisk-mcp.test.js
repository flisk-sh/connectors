import { describe, expect, it } from 'bun:test';
import { call as business } from '../../src/adapters/business.js';
import { call as pages } from '../../src/adapters/pages.js';

const server = (result) => {
  const sent = [];
  return { sent, binding: { fetch: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return Response.json({ jsonrpc: '2.0', id: 1, result }); } } };
};
const noFetch = async () => { throw new Error('the binding carries the call'); };

describe('business and pages adapters (ADR 0178)', () => {
  it('asks the Business tool over its binding', async () => {
    const s = server({ content: [{ type: 'text', text: '{"check":"site"}' }] });
    expect(await business({ action: 'look_at_site', args: { site: 'example.com' }, env: { BUSINESS: s.binding }, fetch: noFetch })).toEqual({ text: '{"check":"site"}' });
    expect(s.sent[0].url).toBe('https://business.flisk.si/mcp');
    expect(s.sent[0].body.params).toEqual({ name: 'look_at_site', arguments: { site: 'example.com' } });
  });

  it('passes a refusal of the service on as a notice, and refuses empty input itself', async () => {
    const s = server({ isError: true, content: [{ type: 'text', text: 'Grow is used up for now.' }] });
    expect(await business({ action: 'customer_plan', args: { site: 'example.com' }, env: { BUSINESS: s.binding }, fetch: noFetch })).toEqual({ notice: 'Grow is used up for now.' });
    await expect(pages({ action: 'check_page', args: { content: '' }, env: {}, fetch: noFetch })).rejects.toThrow('content and name');
  });

  it('names the Pages tool behind how_to', async () => {
    const s = server({ content: [{ type: 'text', text: 'steps' }] });
    expect(await pages({ action: 'how_to', args: {}, env: { PAGES_MCP: s.binding }, fetch: noFetch })).toEqual({ text: 'steps' });
    expect(s.sent[0].body.params.name).toBe('how_to_put_page_online');
  });
});
