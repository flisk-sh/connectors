// The consent page (ADR 0128). The next pull request builds it; until then nobody can finish signing in, so no code is issued.
export async function consent() {
  return new Response('Signing in for outside agents is not finished yet.', { status: 501, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
}
