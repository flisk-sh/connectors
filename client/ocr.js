// OCR phrase parser (ADR 0111, ported from chat's src/ocr.js). "read the text", "ocr this pdf", "text from this photo".
// Returns {cmd: 'ocr'} or null. Apps send the text through the gateway's ocr.read_text with the PDF files they hold.
const QUESTION = /^(?:what|why|how|who|when|where|explain)\b/;
const NON_OCR = /\b(?:write|build|create|code|script|program|app|application|website|clone|guide|tutorial|library|package|api|how to)\b/;
const TARGET = /(?:this|the|my|that|a)?\s*(?:photo|photograph|picture|pic|image|screenshot|pdf|document|doc|page|file|scan|receipt|note|letter|card|slide)/;

export function parseOcrCommand(text) {
  const t = String(text || '').toLowerCase().replace(/[.,!?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 80 || QUESTION.test(t) || NON_OCR.test(t)) return null;
  if (
    new RegExp(`^(?:please\\s+|can you\\s+|could you\\s+|would you\\s+)?(?:read|extract|pull|get|copy|grab|scan|transcribe)\\s+(?:all\\s+)?(?:the\\s+|this\\s+)?text(?:\\s+(?:from|in|of|off|on)\\s+(?:this|it|that|${TARGET.source}))?$`).test(t)
    || new RegExp(`^(?:please\\s+|can you\\s+|could you\\s+)?(?:read|extract|pull|get|copy|grab|scan|transcribe)\\s+(?:the\\s+)?words\\s+(?:from|in|of|on)\\s+(?:this|it|${TARGET.source})$`).test(t)
    || new RegExp(`^(?:please\\s+|can you\\s+|could you\\s+)?(?:run\\s+)?ocr(?:\\s+(?:on|for)\\s+(?:this|it|${TARGET.source})|\\s+(?:this|it|${TARGET.source}))?$`).test(t)
    || new RegExp(`^(?:please\\s+|can you\\s+|could you\\s+)?(?:convert|turn)\\s+(?:this|it|${TARGET.source})\\s+(?:to|into)\\s+text$`).test(t)
    || new RegExp(`^text\\s+from\\s+(?:this|a|the)?\\s*${TARGET.source}$`).test(t)
  ) {
    return {cmd: 'ocr'};
  }
  return null;
}
