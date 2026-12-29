import { describe, expect, it } from 'vitest';

import { validateJson } from '../../ai/ai-json';
import { ANSWERS_PROPERTIES, ANSWERS_REQUIRED, ANSWERS_SYSTEM, knownAnswers, readAnswers } from './reader-answers';

const sure = (value: number, confidence = 0.8) => ({ value, confidence });

describe('reader answers', () => {
  it('asks 14 moods and 5 character questions, each on its own', () => {
    expect(knownAnswers(undefined)).toEqual(Array(19).fill(null));
    expect(ANSWERS_SYSTEM).toContain('never lower one because another is high');
    expect(ANSWERS_SYSTEM).toContain('not about whether the book is led by plot or by character');
  });

  it('keeps what was answered and leaves the rest unknown', () => {
    const answers = readAnswers(
      {
        moods: { dark: sure(0.9), funny: sure(0.8), sad: { value: 'much', confidence: 1 }, tense: sure(4, -1), cosy: sure(1) },
        characters: { growth: sure(0.4) },
        suits: '  Readers who want\n a laugh. ',
      },
      3,
    );
    expect(answers).toEqual({
      moods: { dark: sure(0.9), funny: sure(0.8), tense: sure(1, 0) },
      characters: { growth: sure(0.4) },
      suits: 'Readers who want a laugh.',
    });
  });

  it('reads what the main character is like, and an answer saved without it as unknown for that alone', () => {
    const read = readAnswers({ moods: { dark: sure(0.9) }, characters: { drives: sure(0.2), clever: sure(0.7, 0.4) }, suits: null }, 3)!;
    expect(read.characters).toEqual({ drives: sure(0.2), clever: sure(0.7, 0.4) });
    expect(knownAnswers(read).slice(-2)).toEqual([sure(0.2), null]);
    const old = knownAnswers({ moods: { dark: sure(0.9) }, characters: { flaws: sure(0.6) }, suits: null });
    expect(old.filter(Boolean)).toEqual([sure(0.9), sure(0.6)]);
    expect(old.slice(-2)).toEqual([null, null]);
  });

  it('is no surer than half with no review read, and that counts as unknown in a match', () => {
    const json = { moods: { dark: sure(0.9, 0.9) }, characters: {}, suits: null };
    const blurb = readAnswers(json, 0)!;
    expect(blurb.moods.dark).toEqual(sure(0.9, 0.5));
    expect(knownAnswers(blurb).every((answer) => answer === null)).toBe(true);
    expect(knownAnswers(readAnswers(json, 1)!).filter(Boolean)).toEqual([sure(0.9, 0.9)]);
  });

  it('keeps a line of 25 words and drops a longer one, without refusing the reply', () => {
    const words = (count: number) => ({ moods: {}, characters: {}, suits: Array(count).fill('word').join(' ') });
    expect(readAnswers(words(25), 1)?.suits).toBe(words(25).suits);
    expect(readAnswers(words(26), 1)?.suits).toBeNull();
    const schema = { type: 'object', properties: ANSWERS_PROPERTIES, required: [...ANSWERS_REQUIRED], additionalProperties: false };
    expect(validateJson(words(90), schema)).toBeNull();
  });

  it('reads nothing from a reply without answers', () => {
    expect(readAnswers({ kind: 'fiction' }, 3)).toBeNull();
    expect(readAnswers(null, 3)).toBeNull();
  });
});
