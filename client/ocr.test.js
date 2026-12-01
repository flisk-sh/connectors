import { describe, expect, test } from 'bun:test';
import { parseOcrCommand } from './ocr.js';

describe('OCR phrase parser (ported from chat src/ocr.js)', () => {
  test.each([
    'read the text',
    'Read the text.',
    'please read the text',
    'can you read the text?',
    'read the text from this photo',
    'read text from this pdf',
    'read the text in this image',
    'extract the text from this screenshot',
    'extract text',
    'ocr this pdf',
    'run ocr on this photo',
    'scan the text from this receipt',
    'convert this image to text',
    'text from this photo',
  ])('"%s" triggers ocr', (phrase) => {
    expect(parseOcrCommand(phrase)).toEqual({ cmd: 'ocr' });
  });

  test.each([
    'what is ocr',
    'how does ocr work',
    'read it to me',
    'read the result aloud',
    'read aloud',
    'describe this photo',
    'read package.json',
    'build me an ocr website',
    'write a python script to extract text from a pdf',
    'read the text from this ' + 'word '.repeat(20),
    '',
    null,
  ])('%p is left to the chat or other plugins', (phrase) => {
    expect(parseOcrCommand(phrase)).toBeNull();
  });
});
