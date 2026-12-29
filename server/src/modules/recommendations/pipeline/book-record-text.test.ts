import { describe, expect, it } from 'vitest';

import { isAboutNarration, isEmptyPhrase, readAbout, readSubgenres } from './book-record-text';

const sentence = (length: number) => `W${'word '.repeat(Math.ceil(length / 5)).slice(1, length - 2)}d.`;

describe('readAbout', () => {
  it('keeps a text within the limit and ends it with a full stop', () => {
    expect(readAbout(' A farmer\n cultivates in peace ')).toBe('A farmer cultivates in peace.');
    expect(readAbout('He farms, in peace,')).toBe('He farms, in peace.');
    for (const text of ['He farms.', 'Will he farm?', 'He says “I farm.”', 'He farms…']) expect(readAbout(text)).toBe(text);
  });

  it('trims a longer text at the last sentence end inside the limit', () => {
    const [first, second] = [sentence(150), sentence(200)];
    expect(readAbout(`${first} ${second} ${sentence(100)}`)).toBe(`${first} ${second}`);
  });

  it('does not take a name, a title or a number for the end of a sentence', () => {
    const first = sentence(300);
    for (const name of ['J. R. R. Tolkien', 'Dr. No', '3.5 dragons', 'the U.S. Army', 'Mrs. Hall']) {
      expect(readAbout(`${first} It follows ${name} ${sentence(200)}`)).toBe(first);
      const kept = `It follows ${name} home.`;
      expect(readAbout(`${kept} ${sentence(390)}`)).toBe(kept);
    }
  });

  it('does not end a sentence at an exclamation inside it', () => {
    expect(readAbout(`${sentence(200)} He shouts “Run!” and ${sentence(250)}`)).toBe(sentence(200));
  });

  it('keeps one longer sentence whole up to 800 characters, and nothing beyond that', () => {
    expect(readAbout(sentence(800))).toBe(sentence(800));
    expect(readAbout(`${sentence(500)} ${sentence(100)}`)).toBe(sentence(500));
    expect(readAbout(sentence(801))).toBeNull();
  });

  it('gives nothing for a blank or a mistyped text', () => {
    expect(readAbout('  ')).toBeNull();
    expect(readAbout(7)).toBeNull();
  });
});

describe('isEmptyPhrase', () => {
  it('finds phrases that would fit almost any book', () => {
    for (const text of [
      'Hard to put down',
      'Great story',
      'Engaging',
      'Repetitive and predictable',
      'A real page-turner!',
      "Couldn't put it down",
      'Interesting characters',
      'Boring plot',
      'Well-written book',
      '!!!',
    ]) {
      expect(isEmptyPhrase(text), text).toBe(true);
    }
  });

  it('keeps a phrase with one word of its own', () => {
    for (const text of [
      'slow start',
      'snarky AI companion',
      'believable characters at a magic school',
      'the fights repeat',
      'Page-turner with cliffhangers',
      'Dry and repetitive',
      'Engaging narrative',
      'Hard to read',
      'Интересный мир',
    ]) {
      expect(isEmptyPhrase(text), text).toBe(false);
    }
  });
});

describe('isAboutNarration', () => {
  it('tells the reading aloud from the story', () => {
    for (const text of [
      'Great narration (audiobook)',
      'Two narrators',
      'Superbly narrated',
      'Best as an audio book',
      'Fine voice-acting',
      'A flat performance',
    ]) {
      expect(isAboutNarration(text), text).toBe(true);
    }
    for (const text of ['Engaging narrative', 'Narrative voice', 'Strong voices']) expect(isAboutNarration(text), text).toBe(false);
  });
});

describe('isAboutNarration on the kind of storyteller', () => {
  it('leaves how the story is told with the book', () => {
    for (const text of [
      'Unreliable narrator',
      'The narrator is unreliable',
      'First-person narration',
      'Narrated in the third person',
      'Second person narration',
      'Omniscient narrator',
      'Multiple narrators',
      'Dual narrators',
      'Child narrator',
      'Distinct character voices',
      'Narrative voice',
      "The author's voice",
      'A full cast of memorable characters',
      'Should be read by everyone',
    ]) {
      expect(isAboutNarration(text), text).toBe(false);
    }
  });

  it('still moves the reading aloud', () => {
    for (const text of [
      'Excellent narrator',
      'Great narration',
      'Full cast audiobook',
      'Dual narrators with distinct voices',
      'Child narrator gives a flat performance',
      'Multiple narrators spoil the audio',
      'First-person narration with poor production',
      'First person, read by the author',
      'One narrator for multiple characters',
      'Great voices for each character',
      'Voices for the characters',
      'Muddy audio',
      'Distracting sound effects',
      'Full cast',
      'Read by the author',
      "The reader's voice",
      'The reader’s voice grates',
    ]) {
      expect(isAboutNarration(text), text).toBe(true);
    }
  });
});

describe('readSubgenres', () => {
  const texts = ['A cozy, slice-of-life take on Cultivation.', 'This is a great book with a heist of science fiction.'];
  const tags = ['progression fantasy', 'LitRPG', 'fantasy', 'cozy'];

  it('keeps a subgenre whose support is in what was sent', () => {
    expect(
      readSubgenres(
        [
          { name: ' Cozy  Fantasy ', support: 'cozy slice of life' },
          { name: 'Cultivation', support: 'take on cultivation' },
          { name: 'LitRPG', support: 'litrpg' },
        ],
        texts,
        tags,
      ),
    ).toEqual(['cozy fantasy', 'cultivation', 'litrpg']);
  });

  it('drops one with no support, or support that only starts a word or spans two texts', () => {
    for (const support of ['', ' - ', 'a dragon heist', 'on cultiv', 'cultivation this is', 'fantasy litrpg', 4]) {
      expect(readSubgenres([{ name: 'heist fantasy', support }], texts, tags)).toEqual([]);
    }
  });

  it('drops one whose support means nothing: a lone word that is no tag, only fillers, or a plain genre', () => {
    for (const support of ['the', 'heist', 'cultivation', 'progression', 'this is a great book', 'fantasy', 'science fiction']) {
      expect(readSubgenres([{ name: 'heist fantasy', support }], texts, tags), support).toEqual([]);
    }
    expect(readSubgenres([{ name: 'heist fantasy', support: 'a heist' }], texts, tags)).toEqual(['heist fantasy']);
  });

  it('drops a plain genre', () => {
    for (const name of ['Fantasy', 'science fiction', 'Sci-Fi', 'Science Fiction & Fantasy', 'non-fiction', 'mystery', 'horror']) {
      expect(readSubgenres([{ name, support: 'cozy' }], texts, tags), name).toEqual([]);
    }
  });

  it('keeps three at most, each once', () => {
    const named = (name: string) => ({ name, support: 'cozy' });
    expect(readSubgenres(['fantasy', 'litrpg', 'LitRPG', 'cultivation', 'xianxia', 'gamelit'].map(named), texts, tags)).toEqual([
      'litrpg',
      'cultivation',
      'xianxia',
    ]);
  });

  it('gives none for a broken answer', () => {
    expect(readSubgenres('litrpg', texts, tags)).toEqual([]);
    expect(readSubgenres([null, 'litrpg', { name: 5, support: 'cozy' }, { name: 'x'.repeat(41), support: 'cozy' }], texts, tags)).toEqual([]);
  });
});
