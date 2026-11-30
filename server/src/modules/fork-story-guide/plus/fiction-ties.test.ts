import { describe, expect, it } from 'vitest';
import { nameKey } from '../../story-guides/pipeline/name-text';
import type { TiesCast } from '../../story-guides/pipeline/ties-step';
import { checkPlusTies } from './fiction-ties';

function check(text: string, quote: string, a: string, b: string, aliases: string[] = [], joined = false, type = 'works_for') {
  const namesOf = new Map([
    ['Wren', ['Wren', ...aliases]],
    ['Ada', ['Ada']],
    ['Dr. Mensah', ['Dr. Mensah']],
    ['Tomas', ['Tomas']],
    ['SecUnit', ['SecUnit']],
  ]);
  const lookup = new Map([...namesOf].flatMap(([name, names]) => names.map((alias) => [nameKey(alias), name])));
  const cast: TiesCast = { lookup, namesOf, narrator: 'Wren', filled: null, lines: [] };
  const placement = { wren: 0, ada: 1, tomas: 2, secunit: 3, [nameKey('Dr. Mensah')]: 4 };
  return checkPlusTies([{ a, type, b, quote }], { id: 'c1p1', text }, cast, placement, joined ? new Map([[3, 0]]) : undefined);
}

describe('fiction tie narrator evidence', () => {
  it.each(['works_for', 'protects'])('accepts a class-only alias on the narrator’s resolved cast for %s', (type) => {
    const text = 'I work for Ada as a SecUnit.';
    expect(check(text, text, 'SecUnit', 'Ada', [], true, type).kept).toMatchObject([{ a: 'SecUnit', aEntity: 3, evidence: 'quote' }]);
  });

  it.each(['“I work for Ada,” said Tomas, or so I thought.', '“I work for Ada.” After a very long pause in the hall I thought about it.'])(
    'rejects first person separated from speech by a cast name or more than six words in %s',
    (text) => {
      const result = check(text, text, 'I', 'Ada');
      expect(result.kept).toEqual([]);
      expect(result.dropped).toMatchObject([{ reason: 'first person only in quoted speech' }]);
    },
  );

  it('keeps the narrator’s relation beside someone else’s speech', () => {
    const text = '“I quit,” she said, but I work for Ada.';
    expect(check(text, text, 'I', 'Ada').kept).toMatchObject([{ a: 'Wren', evidence: 'quote' }]);
  });

  it.each(['works_for', 'protects'])('keeps the first-person subject of a speech tag naming Dr. Mensah for %s', (type) => {
    const text = 'I told Dr. Mensah, “I will work for you.”';
    expect(check(text, text, 'I', 'Dr. Mensah', [], false, type).kept).toMatchObject([{ a: 'Wren', evidence: 'quote' }]);
  });

  it('uses ordinary tie evidence when the speech has no first person in the cited quote', () => {
    const text = '“Go away,” said Tomas, but I stayed with Ada.';
    expect(check(text, text, 'I', 'Ada').kept).toMatchObject([{ a: 'Wren', evidence: 'quote' }]);
  });

  it('does not mistake narration before an intervening sentence for a speech tag', () => {
    const text = 'I told Ada. Dr. Mensah said, “I can help.”';
    expect(check(text, text, 'I', 'Dr. Mensah').dropped).toMatchObject([{ reason: 'first person only in quoted speech' }]);
  });

  it('accepts a narrator named The Fool', () => {
    const text = 'The Fool vowed to protect Ada.';
    expect(check(text, text, 'The Fool', 'Ada', ['The Fool'], false, 'protects').kept).toMatchObject([{ a: 'Wren', evidence: 'quote' }]);
  });
});

describe('fiction tie quote spans', () => {
  it('keeps UTF-16 offsets after masking a supplementary-letter alias', () => {
    const text = 'A 𐐀Guard left, but I work for Ada.';
    const quote = 'I work for Ada';
    expect(check(text, quote, 'I', 'Ada', ['𐐀Guard']).kept).toMatchObject([
      { evidence: 'quote', quote: { offset: text.indexOf(quote), text: quote } },
    ]);
  });

  it('validates and anchors the second quote when both masked readings are identical', () => {
    const text = 'A Drone works there.\nAda and Tomas watched.\nA Scout works there.';
    const quote = 'A Scout works there';
    expect(check(text, quote, 'Tomas', 'Ada', ['Drone', 'Scout']).kept).toMatchObject([
      { evidence: 'paragraph', quote: { offset: text.indexOf(quote), text: quote } },
    ]);
  });
});
