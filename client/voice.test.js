import { describe, expect, test } from 'bun:test';
import { isReadAloudCommand, parseVoiceCommand } from './voice.js';

describe('voice.commands ("hey flisk") parser (ported from chat web/src/voice-commands.js)', () => {
  test.each(['hey flisk', 'Hey Flisk!', 'hey, flisk.', 'hi flisk', 'hello flisk', 'ok flisk', 'okay flisk', 'hey flisk, please', 'hey flisk voice talk', 'hey flisk, open oracle'])(
    'wake phrase "%s" opens Voice talk',
    (input) => {
      expect(parseVoiceCommand(input)).toEqual({ cmd: 'talk' });
    },
  );

  test.each([
    ['hey flisk, new chat', { cmd: 'newChat' }],
    ['hey flisk start a new chat', { cmd: 'newChat' }],
    ['hey flisk open plugins', { cmd: 'plugins' }],
    ['hey flisk, open studio', { cmd: 'studio' }],
    ['hey flisk close photo editor', { cmd: 'closeStudio' }],
    ['hey flisk, open settings', { cmd: 'settings' }],
    ['hey flisk choose model', { cmd: 'model' }],
    ['hey flisk connect computer', { cmd: 'computers' }],
    ['hey flisk attach file', { cmd: 'attach' }],
    ['hey flisk dictate', { cmd: 'dictate' }],
    ['hey flisk, read it to me', { cmd: 'readAloud' }],
    ['hey flisk explain mode', { cmd: 'explain' }],
    ['hey flisk stop', { cmd: 'stop' }],
    ['hey flisk, dark mode', { cmd: 'scheme', scheme: 'dark' }],
    ['hey flisk switch to light look', { cmd: 'scheme', scheme: 'light' }],
    ['hey flisk earth theme', { cmd: 'scheme', scheme: 'earth' }],
    ['hey flisk system look', { cmd: 'scheme', scheme: 'system' }],
  ])('"%s" resolves to %j', (input, expected) => {
    expect(parseVoiceCommand(input)).toEqual(expected);
  });

  test('wake phrase with a task strips "hey flisk" and forwards the task', () => {
    expect(parseVoiceCommand('hey flisk, build me a coffee shop website')).toEqual({ cmd: 'task', task: 'build me a coffee shop website' });
    expect(parseVoiceCommand('Hey Flisk what is the weather in Tokyo?')).toEqual({ cmd: 'task', task: 'what is the weather in Tokyo?' });
  });

  test.each(['what is hey flisk?', 'how does hey flisk work', 'explain voice commands', 'build me a shop', 'what is the weather', '', null])('"%p" is left to the chat', (input) => {
    expect(parseVoiceCommand(input)).toBeNull();
  });

  test('a long input is refused', () => {
    expect(parseVoiceCommand('hey flisk ' + 'a'.repeat(300))).toBeNull();
  });
});

describe('read-aloud phrase parser (ported from chat web/src/read-aloud.js)', () => {
  test.each(['read it to me', 'Read it to me.', 'please read it to me', 'can you read that to me?', 'read this to me', 'read it aloud', 'read it out loud', 'read the last result', 'read the answer back to me'])(
    '"%s" reads the result aloud',
    (t) => {
      expect(isReadAloudCommand(t)).toBe(true);
    },
  );

  test('ordinary requests are left to the chat', () => {
    for (const t of ['what is the weather', 'build me a shop', 'read package.json', 'read this file and summarize it', 'how do I read a CSV in Python', '', null]) {
      expect(isReadAloudCommand(t)).toBe(false);
    }
  });
});
