import { describe, expect, it } from 'vitest';

import { portraitScenes } from './portrait';

describe('portraitScenes', () => {
  it('keeps sentences naming the person with the sentence after, in reading order', () => {
    const passages = [
      { text: 'The hall was quiet. Joshen stepped forward first. "Those are our orders," he said. Nobody moved.' },
      { text: 'Morrelia laughed. Tribune Aurelis frowned at her.' },
    ];
    expect(portraitScenes(passages, ['Joshen', 'Tribune Aurelis'])).toEqual([
      'Joshen stepped forward first. "Those are our orders," he said.',
      'Tribune Aurelis frowned at her.',
    ]);
  });

  it('matches whole names only', () => {
    expect(portraitScenes([{ text: 'Joshenwood burned. Nothing else.' }], ['Joshen'])).toEqual([]);
  });

  it('keeps to the word budget and skips a pair that does not fit', () => {
    const pair = (words: number) => `Ana ${'walks '.repeat(words - 2)}far. Rain falls.`;
    const scenes = portraitScenes([{ text: [pair(250), pair(100), pair(100), pair(100), 'Ana waves. Done.'].join(' ') }], ['Ana']);
    expect(scenes.map((scene) => scene.split(' ').length)).toEqual([102, 102, 3]);
  });

  it('keeps at most six pairs', () => {
    expect(portraitScenes([{ text: 'Ana waves. Done. '.repeat(10) }], ['Ana'])).toHaveLength(6);
  });
});
