// Release gates for ONE connector: voice (Edge read-aloud, ADR 0111). Run from worker/: bun gates/voice.gate.mjs
// Same levels as gates/weather.gate.mjs: PASS, FAIL or NOT RUN per level, NOT RUN is never green, exit 1 when any level FAILED.
// The live upstream is Microsoft's public read-aloud socket (speech.platform.bing.com, no key). The gate makes exactly two live
// calls per run: G2 (raw protocol shape) and G3 (the adapter's call()). Every other level is offline.
//
//  G0 catalog       voice.json lists speak only, and the adapter has a speak branch
//  G1 stub tests    the voice unit tests ran (more than zero) and pass
//  G2 contract      the REAL speech socket still answers a speech.config + ssml request with turn.start, audio frames, turn.end
//  G3 adapter live  call({action:'speak'}) with the real socket returns an mp3 whose length fits the sentence; 5 bad inputs answer 400
//                   with no connection opened
//  G4a gateway      the real gateway code refuses no, garbage and tampered tokens (401) and an unknown action (404), zero upstream calls
//  G4b approval     NOT RUN by itself: speak is read-only, so there is no write or spend action to approve
//  G5 canary        the same G3 checks, given a clip cut to a tenth, FAIL: proves the gate can fail
//  G6 production    connectors.flisk.si refuses a voice call without a token with 401
//  G7 prod authed   a signed app call to production returns mp3 audio (needs GATE_APP_TOKEN; NOT RUN without it)
//  G8 in chat       chat plays a reply through the gateway (CONNECTORS_GATEWAY is off: NOT RUN)
import { call as voiceCall, openSocket, ssml } from '../src/adapters/voice.js';
import { secMsGec, TRUSTED_TOKEN } from '../src/sec-ms-gec.js';
import {
  catalogLevel,
  stubTestsLevel,
  gatewayAuthLevel,
  approvalLevel,
  productionLevel,
  productionAuthedLevel,
  inChatLevel,
  report,
  level,
  live,
  ok,
  realFetch,
} from './lib.mjs';

const SAY = 'Good morning. The weather is mild today.';
const WSS = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const uuid = () => crypto.randomUUID().replace(/-/g, '');
const stamp = () => new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)');

// The audio the live call returned, kept so the canary can spoil the same answer without a second network call.
let liveAnswer = null;

const looksLikeMp3 = (b) => (b.length >= 3 && b.subarray(0, 3).toString('latin1') === 'ID3') || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0);

// The checks on a speak answer: mime, base64, an mp3 header, a length that fits the sentence (48 kbit/s = 6000 bytes a second,
// the format the adapter asks for), and not a run of one byte value. Returns the byte count. Throws on a wrong answer.
function answerChecks(answer) {
  ok(answer && answer.mime === 'audio/mpeg', `mime is ${answer && answer.mime}, wanted audio/mpeg`);
  ok(typeof answer.base64 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(answer.base64), 'base64 is not valid base64');
  const bytes = Buffer.from(answer.base64, 'base64');
  ok(looksLikeMp3(bytes), `the audio does not start like an mp3 (first bytes ${bytes.subarray(0, 4).toString('hex')})`);
  const seconds = bytes.length / 6000;
  ok(seconds >= 2 && seconds <= 20, `${seconds.toFixed(1)} s of audio for "${SAY}", wanted 2 to 20 s`);
  const distinct = new Set(bytes).size;
  ok(distinct > 100, `only ${distinct} distinct byte values: that is not speech`);
  return bytes.length;
}

// Bad input is refused before any socket opens: each case must answer 400 and open zero connections.
async function badInputChecks(call) {
  const cases = [
    ['speak', { text: '' }],
    ['speak', { text: 'x'.repeat(1201) }],
    ['speak', { text: 42 }],
    ['speak', { text: 'lone \uD800 surrogate' }],
    ['nope', { text: 'Hello' }],
  ];
  for (const [action, args] of cases) {
    let status = 0;
    let opened = 0;
    await call({
      action,
      args,
      fetch: realFetch,
      open: async () => { opened += 1; throw new Error('a connection was opened for bad input'); },
    }).catch((e) => { status = e.status; });
    ok(status === 400, `${action} ${JSON.stringify(args).slice(0, 40)} answered ${status}, wanted 400`);
    ok(opened === 0, `${action} opened ${opened} connections before refusing`);
  }
}

// The adapter's whole speak path on a call(): one real sentence, then the bad inputs. The canary runs this same function.
async function adapterChecks(call) {
  const answer = await call({ action: 'speak', args: { text: SAY, lang: 'en' }, fetch: realFetch });
  const n = answerChecks(answer);
  await badInputChecks(call);
  return n;
}

// G0
await catalogLevel('voice', ['speak']);

// G1
await stubTestsLevel(['test/adapters/voice.test.js']);

// G2: the raw protocol, without the adapter's frame parser: the socket opens, speech.config and ssml are accepted, and the answer is
// a turn.start, then binary frames whose 2-byte-length header says Path:audio, then turn.end.
async function upstreamShape() {
  const url = `${WSS}?TrustedClientToken=${TRUSTED_TOKEN}&Sec-MS-GEC=${await secMsGec()}&Sec-MS-GEC-Version=2-143.0.3650.96&ConnectionId=${uuid()}`;
  const sock = await openSocket(url);
  try {
    const seen = await new Promise((resolve, reject) => {
      const got = { turnStart: false, audioBytes: 0, firstAudio: null };
      const timer = setTimeout(() => reject(new Error('the speech socket sent no turn.end within 30 s')), 30000);
      sock.addEventListener('message', async (e) => {
        if (typeof e.data === 'string') {
          if (e.data.includes('Path:turn.start')) got.turnStart = true;
          if (e.data.includes('Path:turn.end')) { clearTimeout(timer); resolve(got); }
          return;
        }
        const buf = e.data instanceof ArrayBuffer ? e.data : await e.data.arrayBuffer();
        const headLen = new DataView(buf).getUint16(0);
        const head = new TextDecoder().decode(new Uint8Array(buf, 2, headLen));
        if (!head.includes('Path:audio')) return;
        const audio = new Uint8Array(buf, 2 + headLen);
        got.audioBytes += audio.length;
        if (!got.firstAudio && audio.length >= 4) got.firstAudio = Buffer.from(audio.subarray(0, 4));
      });
      sock.addEventListener('close', () => { clearTimeout(timer); reject(new Error('the speech socket closed before turn.end')); });
      sock.addEventListener('error', () => { clearTimeout(timer); reject(new Error('the speech socket reported an error')); });
      sock.send(`X-Timestamp:${stamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`);
      sock.send(`X-RequestId:${uuid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp()}Z\r\nPath:ssml\r\n\r\n${ssml(SAY, 'en')}`);
    });
    ok(seen.turnStart, 'no turn.start came before the audio');
    ok(seen.audioBytes > 1000, `the audio frames held ${seen.audioBytes} bytes, wanted more than 1000`);
    ok(seen.firstAudio && looksLikeMp3(seen.firstAudio), 'the first audio frame does not start like an mp3');
    return seen.audioBytes;
  } finally {
    try { sock.close(); } catch {}
  }
}
await level('G2', 'upstream contract', async () => live(async () => {
  const bytes = await upstreamShape();
  return { note: `turn.start, ${bytes} audio bytes in Path:audio frames, turn.end` };
}));

// G3: the adapter's call() with the real socket, then the bad inputs. The recorder keeps the real answer for the canary.
await level('G3', 'adapter against the live upstream', async () => live(async () => {
  const recorder = async (a) => {
    const r = await voiceCall(a);
    if (a.action === 'speak' && a.args && a.args.text === SAY) liveAnswer = r;
    return r;
  };
  const n = await adapterChecks(recorder);
  return { note: `${n} bytes of mp3 for a short sentence in ~${(n / 6000).toFixed(1)} s; 5 bad inputs answered 400 with no connection` };
}));

// G4a: a valid read call body for the gateway (the harness refuses before any upstream call).
await gatewayAuthLevel({ connector: 'voice', action: 'speak', args: { text: 'Hello' } });

// G4b: speak is read-only, so there is nothing to approve: the level reports NOT RUN by itself.
await approvalLevel('voice', {});

// G5: the same G3 checks (adapterChecks) run through a wrapper that answers the real sentence with its clip cut to a tenth. The
// cut clip is still a valid mp3 header with the right mime, so only the length check can catch it. The checks must throw.
await level('G5', 'canary: a clip cut to a tenth fails the gates', async () => {
  if (!liveAnswer) return { notRun: 'G3 did not run live (see its reason), so there is no real answer to spoil' };
  const whole = Buffer.from(liveAnswer.base64, 'base64');
  const spoiled = { mime: 'audio/mpeg', base64: whole.subarray(0, Math.floor(whole.length / 10)).toString('base64') };
  const spoiling = async (a) => (a.action === 'speak' && a.args && a.args.text === SAY ? spoiled : voiceCall(a));
  let caught = false;
  await adapterChecks(spoiling).catch(() => { caught = true; });
  ok(caught, 'a clip cut to a tenth was NOT caught: the gates cannot fail');
  return { note: 'a clip cut to a tenth was caught' };
});

// G6
await productionLevel({ connector: 'voice', action: 'speak', args: { text: 'Hello' } });

// G7: production with a signed app token. The answer must be audio/mpeg with a real base64 body.
await productionAuthedLevel(
  { connector: 'voice', action: 'speak', args: { text: SAY, lang: 'en' } },
  (status, text) => {
    ok(status === 200, `production answered ${status}`);
    ok(/audio\/mpeg/.test(text), 'production answer does not carry audio/mpeg');
    ok(/[A-Za-z0-9+/]{1000,}/.test(text), 'production answer carries no real audio body');
  },
  'this is the level that proves the voice binding in production',
);

// G8
await inChatLevel();

report('voice');
