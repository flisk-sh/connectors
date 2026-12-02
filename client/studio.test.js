import { describe, expect, test } from 'bun:test';
import { parseStudioCommand } from './studio.js';

describe('Studio phrase parser (ported from chat web/src/studio-commands.js)', () => {
  test.each(['remove the background', 'Remove the background.', 'please remove background', 'cut out the subject', 'get rid of the backdrop', 'erase the background from this'])('"%s" removes the background', (t) => {
    expect(parseStudioCommand(t)).toEqual({ cmd: 'removeBackground' });
  });

  test.each(["don't remove the background", 'do not remove the background', 'never remove the background', 'remove the text and keep the background', 'remove the text but keep the background', 'stop, do not remove the backdrop'])('%p is not a background removal', (t) => {
    expect(parseStudioCommand(t)?.cmd).not.toBe('removeBackground');
  });

  test.each([
    ['crop to square', '1:1'],
    ['crop this to 16:9', '16:9'],
    ['crop it four by three', '4:3'],
    ['crop to 9 by 16', '9:16'],
    ['crop this', null],
  ])('"%s" crops (%s)', (t, ratio) => {
    expect(parseStudioCommand(t)).toEqual({ cmd: 'crop', ratio });
  });

  test('"read the text" is the OCR command, shared with the ocr connector parser', () => {
    expect(parseStudioCommand('read the text from this photo')).toEqual({ cmd: 'ocr' });
  });

  test.each(['write a story about crop circles', 'how do I crop a photo', 'explain how to crop an image'])('non-photo "%s" with "crop" is left to the chat', (t) => {
    expect(parseStudioCommand(t)).toBeNull();
  });

  test.each(['what is the weather', 'build me a shop', 'write a story about a crop circle in a very long sentence that goes on and on and on and on and on and on', '', null])('%p is left to the chat', (t) => {
    expect(parseStudioCommand(t)).toBeNull();
  });
});
