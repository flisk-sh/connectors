// The voice adapter (Edge read-aloud) with an injected socket opener: SSML, voices, the token, the hedge and refusals.
import { describe, expect, test } from 'bun:test';
import { call, speakBytes, ssml, voiceFor, VOICE, RATE, MAX_SPEAK, SPEAK_TOTAL_MS } from '../../src/adapters/voice.js';
import { secMsGec } from '../../src/sec-ms-gec.js';

// A socket that behaves like Edge's: 'audio' answers the SSML with one audio frame and turn.end; 'silent' never answers.
function frame(header, bytes) {
  const h = new TextEncoder().encode(header);
  const buf = new Uint8Array(2 + h.length + bytes.length);
  new DataView(buf.buffer).setUint16(0, h.length);
  buf.set(h, 2);
  buf.set(bytes, 2 + h.length);
  return buf.buffer;
}

function socket(behavior, bytes = new Uint8Array([1, 2, 3])) {
  const listeners = {};
  const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
  const sock = {
    sent: [],
    closed: false,
    addEventListener(type, fn) {
      (listeners[type] ||= []).push(fn);
    },
    send(msg) {
      sock.sent.push(msg);
      if (behavior === 'audio' && msg.includes('Path:ssml')) {
        queueMicrotask(() => {
          emit('message', { data: frame('Path:audio', bytes) });
          emit('message', { data: 'X-RequestId:x\r\nPath:turn.end\r\n' });
        });
      }
    },
    close() {
      sock.closed = true;
      emit('close', {});
    },
  };
  return sock;
}

// An opener that hands out one socket per ask, in order. 'fail' refuses the connection.
function opener(script) {
  const opened = [];
  const open = async (url) => {
    opened.push(url);
    const step = script[opened.length - 1] || 'fail';
    if (step === 'fail') throw new Error('refused');
    return socket(step);
  };
  return { open, opened };
}

describe('the SSML request', () => {
  test('uses Ava Multilingual, the locale heard, and escapes the text', () => {
    const x = ssml('Tom & <Jerry>', 'uk');
    expect(VOICE).toBe('en-US-AvaMultilingualNeural');
    expect(x).toContain(`<voice name='${VOICE}'>`);
    expect(x).toContain("xml:lang='uk-UA'");
    expect(x).toContain('Tom &amp; &lt;Jerry&gt;');
    expect(x).not.toContain('<lang');
    expect(ssml('hi', 'zz')).toContain("xml:lang='en-US'");
    expect(ssml('Hello', 'en')).toContain(`rate='${RATE}'`);
  });

  test('native voices for five languages, Ava for every other', () => {
    expect(voiceFor('nl')).toBe('nl-NL-FennaNeural');
    expect(voiceFor('es')).toBe('es-ES-ElviraNeural');
    expect(voiceFor('de')).toBe('de-DE-KatjaNeural');
    expect(voiceFor('pt')).toBe('pt-BR-FranciscaNeural');
    expect(voiceFor('fr-CA')).toBe('fr-FR-DeniseNeural');
    for (const l of ['en', 'uk', 'ru', '']) expect(voiceFor(l)).toBe(VOICE);
    expect(ssml('Hallo', 'nl')).toContain("<voice name='nl-NL-FennaNeural'>");
  });

  test('the connection token is the v2 form and changes every 5 minutes', async () => {
    const a = await secMsGec(Date.UTC(2026, 10, 13, 12, 0, 1));
    expect(a).toMatch(/^[0-9A-F]+-[0-9A-F]{64}$/);
    expect(await secMsGec(Date.UTC(2026, 10, 13, 12, 4, 59))).toBe(a);
    expect(await secMsGec(Date.UTC(2026, 10, 13, 12, 5, 0))).not.toBe(a);
  });
});

describe('speakBytes (the hedged ask)', () => {
  test('the happy path returns the audio bytes of the first ask', async () => {
    const { open, opened } = opener(['audio']);
    const bytes = await speakBytes('hi there', 'en', { open, hedgeMs: 0 });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toContain('TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4');
  });

  test('when the first ask stalls, a second ask on a new connection wins', async () => {
    const { open, opened } = opener(['silent', 'audio']);
    const bytes = await speakBytes('hi', '', { open, hedgeMs: 20, totalMs: 100 });
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(opened).toHaveLength(2);
  });

  test('when the first connection is refused, the second ask goes out at once', async () => {
    const { open, opened } = opener(['fail', 'audio']);
    expect(Array.from(await speakBytes('hi', '', { open, hedgeMs: 5000, totalMs: 100 }))).toEqual([1, 2, 3]);
    expect(opened).toHaveLength(2);
  });

  test('a connect that never completes gives up as a 504 on both asks, and does not hang the caller', async () => {
    const hang = () => new Promise(() => {});
    await expect(speakBytes('hi', '', { open: hang, hedgeMs: 5, openMs: 30, totalMs: 60000 })).rejects.toMatchObject({ status: 504 });
  });

  test('a connect that arrives after the caller gave up is closed, not leaked', async () => {
    const late = socket('audio');
    const open = () => new Promise((ok) => setTimeout(() => ok(late), 60));
    await expect(speakBytes('hi', '', { open, hedgeMs: 0, openMs: 20, totalMs: 60000 })).rejects.toMatchObject({ status: 504 });
    await new Promise((r) => setTimeout(r, 150));
    expect(late.closed).toBe(true);
  });

  test('upstream errors on every ask reject with the last error, and no audio rejects', async () => {
    await expect(speakBytes('hi', '', { open: opener(['fail', 'fail']).open, hedgeMs: 20 })).rejects.toThrow('refused');
    await expect(speakBytes('hi', '', { open: opener(['silent', 'silent']).open, hedgeMs: 0, totalMs: 20 })).rejects.toThrow('sent no audio');
  });

  test('nothing to say is refused before any connection', async () => {
    const { open, opened } = opener(['audio']);
    await expect(speakBytes('   ', '', { open })).rejects.toThrow('nothing to say');
    expect(opened).toHaveLength(0);
  });
});

describe('call (the gateway entry point)', () => {
  test('speak returns the mime type and the whole mp3 as base64, when the audio is long enough', async () => {
    const big = socketWithBytes(new Uint8Array(600).fill(7));
    const out = await call({ action: 'speak', args: { text: 'Hello', lang: 'EN' }, fetch, open: big });
    expect(out.mime).toBe('audio/mpeg');
    expect(Buffer.from(out.base64, 'base64').length).toBe(600);
  });

  test('an upstream that streams more than the audio cap is a 502, not an unbounded body', async () => {
    // Twelve 1 MB audio frames (12 MB, over the 8 MB cap) then turn.end, as in the reported repro.
    const frames = Array.from({ length: 12 }, () => new Uint8Array(1024 * 1024).fill(9));
    const streaming = () => {
      const listeners = {};
      const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
      return {
        sent: [],
        closed: false,
        addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
        send(msg) {
          this.sent.push(msg);
          if (msg.includes('Path:ssml')) {
            queueMicrotask(() => {
              for (const f of frames) emit('message', { data: frame('Path:audio', f) });
              emit('message', { data: 'X-RequestId:x\r\nPath:turn.end\r\n' });
            });
          }
        },
        close() { this.closed = true; emit('close', {}); },
      };
    };
    await expect(call({ action: 'speak', args: { text: 'Hi' }, fetch, open: async () => streaming() })).rejects.toMatchObject({ status: 502, message: 'the voice service sent too much audio' });
  });

  test('a short answer from upstream is a 502, not audio', async () => {
    await expect(call({ action: 'speak', args: { text: 'Hi' }, fetch, open: socketWithBytes(new Uint8Array(10)) })).rejects.toMatchObject({ status: 502 });
  });

  test('an upstream refusal reaches the caller as a plain error (the gateway answers 502)', async () => {
    await expect(call({ action: 'speak', args: { text: 'Hi' }, fetch, open: async () => { throw new Error('the voice service answered 503'); } })).rejects.toThrow('answered 503');
  });

  test('bad input is a 400 and nothing is opened', async () => {
    const calls = [];
    const open = async () => (calls.push(1), socket('audio'));
    await expect(call({ action: 'speak', args: {}, fetch, open })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'speak', args: { text: '   ' }, fetch, open })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'speak', args: { text: 'a'.repeat(MAX_SPEAK + 1) }, fetch, open })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'set', args: { text: 'x' }, fetch, open })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });

  test('the limit counts characters (code points), not UTF-16 units: 1200 emoji are accepted, 1201 are not', async () => {
    const emoji = '\u{1F600}';
    const ok = await call({ action: 'speak', args: { text: emoji.repeat(MAX_SPEAK) }, fetch, open: async () => socket('audio', new Uint8Array(600).fill(7)) });
    expect(ok).toMatchObject({ mime: 'audio/mpeg' });
    await expect(call({ action: 'speak', args: { text: emoji.repeat(MAX_SPEAK + 1) }, fetch, open: async () => socket('audio') })).rejects.toMatchObject({ status: 400 });
    await expect(call({ action: 'speak', args: { text: 'a'.repeat(MAX_SPEAK + 1) }, fetch, open: async () => socket('audio') })).rejects.toMatchObject({ status: 400 });
  });

  test('ssml never cuts an emoji in half when the text is long', () => {
    const x = ssml('\u{1F600}'.repeat(MAX_SPEAK), 'en');
    expect(x).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(Array.from(x.match(/\u{1F600}/gu)).length).toBe(MAX_SPEAK);
  });

  test('text with a lone UTF-16 surrogate is a 400 (malformed input), not an upstream 502, and nothing is opened', async () => {
    const calls = [];
    const open = async () => (calls.push(1), socket('audio'));
    await expect(call({ action: 'speak', args: { text: 'ab\ud800cd' }, fetch, open })).rejects.toMatchObject({ status: 400, message: 'text must be valid unicode' });
    await expect(call({ action: 'speak', args: { text: 'ab\udc00cd' }, fetch, open })).rejects.toMatchObject({ status: 400, message: 'text must be valid unicode' });
    await expect(call({ action: 'speak', args: { text: 'ab\ud83d\ude00cd' }, fetch, open: async () => (calls.push(1), socket('audio', new Uint8Array(600).fill(7))) })).resolves.toMatchObject({ mime: 'audio/mpeg' });
    expect(calls).toHaveLength(1);
  });
});

// A socket that sends one audio frame for the SSML and then never sends turn.end (a slow or cut-off answer).
function partialSocket(bytes, { closeAfter = false } = {}) {
  const listeners = {};
  const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
  return {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    send(msg) {
      if (!msg.includes('Path:ssml')) return;
      queueMicrotask(() => {
        emit('message', { data: frame('Path:audio', bytes) });
        if (closeAfter) emit('close', {});
      });
    },
    close() { emit('close', {}); },
  };
}

describe('an answer that is cut short is an error, never a silently truncated clip', () => {
  test('the whole-ask cap for speak fits a 1200-character text (120 s)', () => {
    expect(SPEAK_TOTAL_MS).toBe(120000);
  });

  test('when the whole-ask cap fires before turn.end, the ask rejects with 504 and does not resolve the partial audio', async () => {
    await expect(speakBytes('hi', '', { open: async () => partialSocket(new Uint8Array(600).fill(7)), hedgeMs: 0, totalMs: 40 }))
      .rejects.toMatchObject({ status: 504 });
  });

  test('a socket that closes before turn.end is a 502, not a clip', async () => {
    await expect(call({ action: 'speak', args: { text: 'Hello' }, fetch, open: async () => partialSocket(new Uint8Array(600).fill(7), { closeAfter: true }) }))
      .rejects.toMatchObject({ status: 502 });
  });
});

// An opener for a single ask that answers with the given bytes.
function socketWithBytes(bytes) {
  return async () => socket('audio', bytes);
}

// A socket that answers the SSML with the given raw frames (binary ArrayBuffers or text), then turn.end.
function socketWithFrames(frames) {
  const listeners = {};
  const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
  return {
    addEventListener(type, fn) {
      (listeners[type] ||= []).push(fn);
    },
    send(msg) {
      if (!msg.includes('Path:ssml')) return;
      queueMicrotask(() => {
        for (const data of frames) emit('message', { data });
        emit('message', { data: 'X-RequestId:x\r\nPath:turn.end\r\n' });
      });
    },
    close() {
      emit('close', {});
    },
  };
}

describe('malformed binary frames do not cost the audio that follows', () => {
  const audio = frame('Path:audio', new Uint8Array(600).fill(7));

  test('a 1-byte binary frame is skipped and the later audio still counts', async () => {
    const sock = socketWithFrames([new Uint8Array([0x07]).buffer, audio]);
    const out = await call({ action: 'speak', args: { text: 'Hello' }, fetch, open: async () => sock });
    expect(Buffer.from(out.base64, 'base64').length).toBe(600);
  });

  test('a header length that exceeds the frame is skipped and the later audio still counts', async () => {
    const bad = new Uint8Array([0x7f, 0xff, 0x41, 0x42]).buffer;
    const sock = socketWithFrames([bad, audio]);
    const out = await call({ action: 'speak', args: { text: 'Hello' }, fetch, open: async () => sock });
    expect(Buffer.from(out.base64, 'base64').length).toBe(600);
  });
});

describe('many tiny audio frames (a hostile upstream) keep only the audio, not one buffer per frame', () => {
  // Each frame here is a 1-byte audio frame behind a header of about 140 bytes. The audio is what the cap counts; the frames
  // must not pin memory of their own, or 100k frames (100 KB of audio) would hold about 120 MB.
  const HEADER = new TextEncoder().encode('X-RequestId:0123456789abcdef0123456789abcdef\r\nContent-Type:audio/mpeg\r\nX-StreamId:0123456789abcdef0123456789abcdef\r\nPath:audio\r\n');
  const tinyFrame = (byte) => {
    const buf = new Uint8Array(2 + HEADER.length + 1);
    new DataView(buf.buffer).setUint16(0, HEADER.length);
    buf.set(HEADER, 2);
    buf[buf.length - 1] = byte;
    return buf.buffer;
  };
  test('100k one-byte frames return all of their audio and hold about the audio size, not the frame count', async () => {
    const listeners = {};
    const emit = (type, ev) => (listeners[type] || []).forEach((fn) => fn(ev));
    const sock = { addEventListener(t, fn) { (listeners[t] ||= []).push(fn); }, send() {}, close() { emit('close', {}); } };
    const count = 100_000;
    let rssAtPeak = 0;
    const base = process.memoryUsage().rss;
    setTimeout(async () => {
      for (let i = 0; i < count; i++) emit('message', { data: tinyFrame(i & 0xff) });
      await new Promise((r) => setTimeout(r, 50));
      Bun.gc(true);
      rssAtPeak = process.memoryUsage().rss;
      emit('message', { data: 'X-RequestId:x\r\nPath:turn.end\r\n' });
    }, 20);
    const bytes = await speakBytes('hi', '', { open: async () => sock, hedgeMs: 0, totalMs: 30000 });
    expect(bytes.length).toBe(count);
    expect(bytes[0]).toBe(0);
    expect(bytes[count - 1]).toBe((count - 1) & 0xff);
    expect(rssAtPeak - base).toBeLessThan(40 * 1024 * 1024);
  }, 60000);
});
