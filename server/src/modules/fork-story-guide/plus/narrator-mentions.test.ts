import { describe, expect, it } from 'vitest';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import { mentionIsNarrator, speechRanges } from './narrator-mentions';

const lexicon = storyLexicon('en');
const keys = new Set(['secunit', 'secunits']);
const narrates = (text: string, mention = 'SecUnit', names: ReadonlySet<string> = keys) =>
  mentionIsNarrator(text, text.lastIndexOf(mention), mention, names, lexicon);

describe('mentionIsNarrator', () => {
  it('counts a singular title with no article, number or possessive before it', () => {
    expect(narrates('SecUnit walked in.')).toBe(true);
    expect(narrates('Then SecUnit walked in.')).toBe(true);
    expect(narrates('They left. SecUnit stayed.')).toBe(true);
  });

  it('leaves out a plural title', () => {
    expect(narrates('There were only three SecUnits for DeltFall.', 'SecUnits')).toBe(false);
    expect(narrates('SecUnits walked in.', 'SecUnits')).toBe(false);
  });

  it('leaves out a title after an article, a number or a possessive determiner', () => {
    expect(narrates('It was a SecUnit.')).toBe(false);
    expect(narrates('The SecUnit must be part of that.')).toBe(false);
    expect(narrates('They had two SecUnit modules.')).toBe(false);
    expect(narrates('They had 3 SecUnit modules.')).toBe(false);
    expect(narrates('I do not think our SecUnit is part of it.')).toBe(false);
  });

  it('keeps a singular name that ends in s', () => {
    expect(narrates('Lucas walked in.', 'Lucas', new Set(['lucas']))).toBe(true);
  });
});

describe('speechRanges', () => {
  it('closes speech at a paragraph end', () => {
    const text = '“I went,” she said.\n“I stayed\nI left.';
    expect(speechRanges(text).map(([from, to]) => text.slice(from, to))).toEqual(['“I went,', '“I stayed']);
  });
});

it.each(["Dax's SecUnit turned.", 'Dax’s SecUnit turned.', 'The pilots’ SecUnit turned.'])(
  'treats the possessive noun in %s as class evidence',
  (text) => {
    expect(narrates(text)).toBe(false);
  },
);

it('treats a determiner consumed by the alias as class evidence', () => {
  expect(narrates('Ada saw the SecUnit.', 'the SecUnit')).toBe(false);
  expect(narrates('Ada saw our SecUnit.', 'our SecUnit')).toBe(false);
});

it('keeps a narrator alias with a capitalized article', () => {
  expect(narrates('The Fool walked in.', 'The Fool', new Set(['the fool']))).toBe(true);
});

it.each([
  ["'I work for Ada,' said Tomas.", "'I work for Ada,"],
  ['‘I work for Ada,’ said Tomas.', '‘I work for Ada,'],
  ['“He called it ‘work’, and I agree,” said Tomas.', '“He called it ‘work’, and I agree,'],
  ["'He called it ‘work’, and I agree,' said Tomas.", "'He called it ‘work’, and I agree,"],
  ['«I work for Ada», said Tomas.', '«I work for Ada'],
])('recognizes the speech in %s', (text, spoken) => {
  expect(speechRanges(text).map(([from, to]) => text.slice(from, to))).toEqual([spoken]);
});

it('keeps apostrophes and leading elisions in narration', () => {
  expect(speechRanges("I told 'em Dax's guard works for Ada.")).toEqual([]);
  const text = "'I told 'em 'tis Ada's guard,' said Tomas.";
  expect(speechRanges(text).map(([from, to]) => text.slice(from, to))).toEqual(["'I told 'em 'tis Ada's guard,"]);
});

it('leaves elisions outside a later single-quoted exchange', () => {
  const text = "I told ‘em ‘tis late, but Tomas said 'we can stay'.";
  expect(speechRanges(text)).toEqual([[text.indexOf("'we"), text.lastIndexOf("'")]]);
});

it.each([
  "I checked the SecUnits' feeds.",
  'I checked the SecUnits’ feeds.',
  "I told 'em and then I left.",
  'I told ‘em and then I left.',
  '‘Tis time, I thought.',
  "I said nothin' and walked away.",
  'I saw ‘the start of a thought.\nThe paragraph ended there.’',
  'I saw ‘an unclosed quote.',
  'I called (‘I left,’) a bad example.',
  '“I left.” Then ‘work’ came to mind.',
  '\u2014 I left when the screen went dark.',
  'I started \u2014 then I stopped.',
])('leaves narration outside speech in %s', (text) => {
  const doubleQuote = text.startsWith('“');
  expect(speechRanges(text)).toEqual(doubleQuote ? [[0, text.indexOf('”')]] : []);
});

it.each([
  ["'I checked the SecUnits' feeds and said nothin' to them,' Tomas said.", "'I checked the SecUnits' feeds and said nothin' to them,"],
  ['‘I checked the SecUnits’ feeds and said nothin’ to them,’ Tomas said.', '‘I checked the SecUnits’ feeds and said nothin’ to them,'],
  ["'I will wait by the train' she said.", "'I will wait by the train"],
])('does not mistake an apostrophe for a quote boundary in %s', (text, spoken) => {
  expect(speechRanges(text).map(([from, to]) => text.slice(from, to))).toEqual([spoken]);
});

it('uses the Spanish lexicon’s horizontal-bar opener', () => {
  const text = '\u2015 Trabajo para Ada.';
  expect(speechRanges(text, storyLexicon('es'))).toEqual([[0, text.length]]);
});

it('leaves Spanish dash tags and trailing narration outside speech', () => {
  const text = '  \u2014No \u2014dije, y trabajé para Ada.\n\u2014Sí \u2014dije\u2014, pero aún me quedo.';
  expect(speechRanges(text, storyLexicon('es')).map(([from, to]) => text.slice(from, to))).toEqual([
    '\u2014No ',
    '\u2014Sí ',
    '\u2014, pero aún me quedo.',
  ]);
});

it('requires a Spanish dialogue dash to start the line', () => {
  expect(speechRanges('Llegué \u2014me senté un rato.', storyLexicon('es'))).toEqual([]);
});
