// Studio (ADR 0111): links to the photo editor and the PDF tools. Both run in the visitor's browser, so the adapter only
// answers the link to open: {url}. It makes no request, keeps no state and reads no platform env.
// Apps open the URL in their frame (chat's Studio.jsx bridge checks the origin, STUDIO_ORIGIN).
export const STUDIO_ORIGIN = 'https://studio.flisk.si';
export const LINKS = { open_editor: '/#editor', open_pdf_tools: '/#merge' };

// The gateway calls this. An action that is not one of the two links is refused.
export async function call({ action }) {
  if (!Object.hasOwn(LINKS, action)) throw Object.assign(new Error(`unknown studio action: ${action}`), { status: 400 });
  return { url: `${STUDIO_ORIGIN}${LINKS[action]}` };
}
