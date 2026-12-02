// Voice (ADR 0111): Microsoft Edge's read-aloud service with the Ava Multilingual voice, ported from chat's src/tts.js.
// Action: speak {text, lang?} -> {mime: 'audio/mpeg', base64}. The gateway answers JSON only, so the whole mp3 comes back
// as base64; the streaming path of chat's GET /voice stays in chat until the gateway can stream (ADR 0111 step 2).
// The Edge token is a public constant (see sec-ms-gec.js), so the adapter needs no platform env and no user token.
// The socket upgrade goes through the gateway's fetch (tests stub `open` instead). Nothing is logged or stored.
import { secMsGec, TRUSTED_TOKEN } from '../sec-ms-gec.js';

export const VOICE = 'en-US-AvaMultilingualNeural';
// Languages with a native voice from the same service (Dutch, Spanish, German, Portuguese Brazil, French); the rest keep Ava.
export const VOICES = { nl: 'nl-NL-FennaNeural', es: 'es-ES-ElviraNeural', de: 'de-DE-KatjaNeural', pt: 'pt-BR-FranciscaNeural', fr: 'fr-FR-DeniseNeural' };
export const voiceFor = (lang = '') => VOICES[String(lang).slice(0, 2).toLowerCase()] || VOICE;
export const RATE = '-12%'; // slower and warmer than Ava's default
export const PITCH = '-4Hz';
export const MAX_SPEAK = 1200;
// The most mp3 bytes one ask may collect from upstream. A 1200-character text is well under this; anything above is a
// misbehaving or hostile upstream, so the ask stops and the caller gets a 502 instead of an unbounded base64 body.
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const WSS = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
  Pragma: 'no-cache',
  'Cache-Control': 'no-cache',
};
// Two-letter code -> the locale the voice is told to speak.
export const LOCALES = { en: 'en-US', uk: 'uk-UA', ru: 'ru-RU', es: 'es-ES', de: 'de-DE', fr: 'fr-FR', it: 'it-IT', pt: 'pt-BR', pl: 'pl-PL', nl: 'nl-NL', tr: 'tr-TR', cs: 'cs-CZ', sk: 'sk-SK', ro: 'ro-RO', hu: 'hu-HU', sv: 'sv-SE', da: 'da-DK', no: 'nb-NO', fi: 'fi-FI', el: 'el-GR', bg: 'bg-BG', hr: 'hr-HR', he: 'he-IL', ar: 'ar-SA', fa: 'fa-IR', hi: 'hi-IN', ja: 'ja-JP', ko: 'ko-KR', zh: 'zh-CN', vi: 'vi-VN', th: 'th-TH', id: 'id-ID', ms: 'ms-MY', kk: 'kk-KZ', lt: 'lt-LT', lv: 'lv-LV', et: 'et-EE', sl: 'sl-SI', ka: 'ka-GE' };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// The service rejects <lang> ("SSML is invalid"); the voice hears the language from the words, and xml:lang carries the locale.
export function ssml(text, lang = '') {
  const loc = LOCALES[String(lang).slice(0, 2).toLowerCase()] || 'en-US';
  const body = esc(String(text).slice(0, MAX_SPEAK));
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${loc}'><voice name='${voiceFor(lang)}'><prosody pitch='${PITCH}' rate='${RATE}' volume='+0%'>${body}</prosody></voice></speak>`;
}

const uuid = () => crypto.randomUUID().replace(/-/g, '');
const stamp = () => new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)');

// A WebSocket with Edge's headers. Workers open it with fetch + Upgrade (the gateway's fetch); Bun (tests, local) with its own.
export async function openSocket(url, fetchImpl = fetch) {
  if (typeof WebSocketPair !== 'undefined') {
    const res = await fetchImpl(url.replace('wss://', 'https://'), { headers: { ...HEADERS, Upgrade: 'websocket' }, redirect: 'manual' });
    if (!res.webSocket) throw new Error(`the voice service answered ${res.status}`);
    res.webSocket.accept();
    return res.webSocket;
  }
  const ws = new WebSocket(url, { headers: HEADERS });
  ws.binaryType = 'arraybuffer';
  await new Promise((ok, no) => {
    ws.addEventListener('open', ok, { once: true });
    ws.addEventListener('error', () => no(new Error('the voice service refused the connection')), { once: true });
  });
  return ws;
}

// One ask on its own connection. Resolves with all the mp3 bytes once the turn ends (or the socket closes, or the
// time runs out); rejects when no audio came. Binary frames are: 2-byte header length, the header, then mp3 bytes.
export async function askOnce(words, lang, open, totalMs) {
  const sock = await open(`${WSS}?TrustedClientToken=${TRUSTED_TOKEN}&Sec-MS-GEC=${await secMsGec()}&Sec-MS-GEC-Version=2-143.0.3650.96&ConnectionId=${uuid()}`);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let overflow = false;
    let chain = Promise.resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.close(); } catch {}
      if (overflow) return reject(Object.assign(new Error('the voice service sent too much audio'), { status: 502 }));
      const size = chunks.reduce((n, c) => n + c.length, 0);
      if (!size) return reject(new Error('the voice service sent no audio'));
      const out = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      resolve(out);
    };
    // Frames still being read finish first, then the answer is final.
    const end = () => { chain.then(finish, finish); };
    const timer = setTimeout(end, totalMs);
    sock.addEventListener('message', (e) => {
      if (typeof e.data === 'string') {
        if (e.data.includes('Path:turn.end')) end();
        return;
      }
      chain = chain.then(async () => {
        const buf = e.data instanceof ArrayBuffer ? e.data : await e.data.arrayBuffer();
        const headLen = new DataView(buf).getUint16(0);
        if (!new TextDecoder().decode(new Uint8Array(buf, 2, headLen)).includes('Path:audio')) return;
        const audio = new Uint8Array(buf, 2 + headLen);
        if (overflow || !audio.length) return;
        if (total + audio.length > MAX_AUDIO_BYTES) {
          // Stop collecting and end the ask now; finish rejects with a 502 instead of returning the audio.
          overflow = true;
          chunks.length = 0;
          end();
          return;
        }
        total += audio.length;
        chunks.push(audio);
      });
    });
    sock.addEventListener('close', end);
    sock.addEventListener('error', end);
    sock.send(`X-Timestamp:${stamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`);
    sock.send(`X-RequestId:${uuid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp()}Z\r\nPath:ssml\r\n\r\n${ssml(words, lang)}`);
  });
}

// Hedged (ADR 0111, chat's speakStream): when no answer has come 'hedgeMs' after the first ask, a second ask goes out on a
// new connection; when the first ask fails, the second goes out at once. The first answer that comes back wins.
export function speakBytes(text, lang = '', { open, hedgeMs = 800, totalMs = 60000 } = {}) {
  const words = String(text || '').trim();
  if (!words) return Promise.reject(new Error('nothing to say'));
  return new Promise((resolve, reject) => {
    let done = false;
    let started = 0;
    let failed = 0;
    let hedge = null;
    let last = null;
    const settle = () => { done = true; clearTimeout(hedge); };
    const start = () => {
      started++;
      askOnce(words, lang, open, totalMs).then(
        (bytes) => { if (!done) { settle(); resolve(bytes); } },
        (err) => {
          last = err;
          failed++;
          if (done) return;
          if (failed === started && started >= 2) { settle(); reject(last); } else if (started < 2) { clearTimeout(hedge); start(); }
        },
      );
    };
    start();
    if (hedgeMs && started < 2) hedge = setTimeout(() => { if (!done && started < 2) start(); }, hedgeMs);
  });
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const badInput = (message) => Object.assign(new Error(message), { status: 400 });

// The gateway calls this. Only speak exists; anything else is refused.
export async function call({ action, args, fetch: fetchImpl, ...rest }) {
  if (action !== 'speak') throw badInput(`unknown voice action: ${action}`);
  const input = args && typeof args === 'object' ? args : {};
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text || text.length > MAX_SPEAK) throw badInput(`text must be 1 to ${MAX_SPEAK} characters`);
  // A lone surrogate is not text: the service cannot encode it, so refuse it here instead of as an upstream failure.
  if (LONE_SURROGATE.test(text)) throw badInput('text must be valid unicode');
  const lang = typeof input.lang === 'string' ? input.lang.slice(0, 2).toLowerCase() : '';
  const open = rest.open || ((url) => openSocket(url, fetchImpl));
  const bytes = await speakBytes(text, lang, { open });
  if (bytes.length < 500) throw Object.assign(new Error('the voice service sent no audio'), { status: 502 });
  return { mime: 'audio/mpeg', base64: toBase64(bytes) };
}
