import { escapeRegExp, isNumberOnly, nameKey, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { ENGLISH_STORY_LEXICON, type StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import { variantKey } from './name-variants';

const ARTICLES: Readonly<Record<string, readonly string[]>> = {
  en: ['a', 'an', 'the'],
  es: ['un', 'una', 'unos', 'unas', 'el', 'la', 'los', 'las'],
};
const DETERMINERS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: new Set([...ARTICLES.en, 'my', 'your', 'his', 'her', 'its', 'our', 'their']),
  es: new Set([
    ...ARTICLES.es,
    ...['mi', 'mis', 'tu', 'tus', 'su', 'sus'],
    ...['nuestro', 'nuestra', 'nuestros', 'nuestras', 'vuestro', 'vuestra', 'vuestros', 'vuestras'],
  ]),
};

const PREVIOUS_WORD = /([\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*['’]?)\s+$/u;
const BETWEEN_LETTERS = /(?<=\p{L})['‘’](?=\p{L})/uy;
const LEADING_ELISION = /(?<!\p{L})['‘’](?:em|tis|twas|twere|twill|twould|cause|round|bout|til|nuff|n|\d{2})(?![\p{L}\p{N}_])/iuy;
const SINGLE_MARK = /['‘’]/gu;
const SINGLE_OPEN = /(?<!\S)['‘](?=[\p{L}\p{N}\p{P}])/uy;
const SINGLE_CLOSE = /(?<=\S)['’](?!\p{L})/uy;
const TRAILING_ELISION =
  /\b(?:(?:no|some|any|every)thin|goin|doin|bein|sayin|talkin|thinkin|lookin|comin|tryin|workin|walkin|runnin|gettin|waitin|ol|an|o)(?=['’])/giu;
const PLURAL_POSSESSIVE = /(?<=\p{L}[sS])['’](?=[ \t]+\p{Ll})/uy;
const QUOTE_END: Readonly<Record<string, string>> = { '“': '”', '«': '»', '"': '"' };

const fold = (text: string) => text.replace(/’/g, "'");

function singleQuotes(line: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const opens: number[] = [];
  const elisions = new Set([...line.matchAll(TRAILING_ELISION)].map(({ index, 0: word }) => index + word.length));
  for (const { index, 0: mark } of line.matchAll(SINGLE_MARK)) {
    BETWEEN_LETTERS.lastIndex = LEADING_ELISION.lastIndex = SINGLE_OPEN.lastIndex = SINGLE_CLOSE.lastIndex = PLURAL_POSSESSIVE.lastIndex = index;
    if (BETWEEN_LETTERS.test(line) || LEADING_ELISION.test(line) || elisions.has(index)) continue;
    if (SINGLE_OPEN.test(line)) {
      opens.push(index);
    } else if (SINGLE_CLOSE.test(line) && !PLURAL_POSSESSIVE.test(line)) {
      const open = opens.at(-1);
      if (open !== undefined && (line[open] === '‘' ? mark === '’' : mark === "'")) {
        pairs.set(open, index);
        opens.pop();
      }
    }
  }
  return pairs;
}

export function speechRanges(text: string, lexicon: StoryLexicon = ENGLISH_STORY_LEXICON): [number, number][] {
  const ranges: [number, number][] = [];
  const dashStarts = new Set<number>();
  for (const match of text.matchAll(lexicon.dialogue)) {
    if (/^[ \t]*[\u2013\u2014\u2015]/u.test(match[0])) dashStarts.add(match.index);
  }
  const allowSingle = !/["“”«»]/u.test(text);
  let offset = 0;
  for (const line of text.split('\n')) {
    if (dashStarts.has(offset)) {
      const dashes = [...line.matchAll(/[\u2013\u2014\u2015]/gu)].map(({ index }) => index);
      for (let i = 0; i < dashes.length; i += 2) ranges.push([offset + dashes[i], offset + (dashes[i + 1] ?? line.length)]);
      offset += line.length + 1;
      continue;
    }
    const singles = singleQuotes(line);
    const closes: (number | string)[] = [];
    let open = 0;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (closes.at(-1) === char || closes.at(-1) === i) {
        closes.pop();
        if (!closes.length) ranges.push([offset + open, offset + i]);
        continue;
      }
      const close = QUOTE_END[char] ?? (allowSingle || closes.length > 0 ? singles.get(i) : undefined);
      if (close === undefined) continue;
      if (!closes.length) open = i;
      closes.push(close);
    }
    if (closes.length) ranges.push([offset + open, offset + line.length]);
    offset += line.length + 1;
  }
  return ranges;
}

export function insideRanges(ranges: readonly [number, number][], index: number): boolean {
  return ranges.some(([from, to]) => index >= from && index < to);
}

/** Whole-word occurrences of any of the names, longest first, apostrophes compared as one. */
export function nameMentions(text: string, names: readonly string[]): { index: number; text: string }[] {
  const unique = [...new Set(names.map(fold).filter(Boolean))].sort((a, b) => b.length - a.length).map(escapeRegExp);
  if (!unique.length) return [];
  const finder = new RegExp(`(?<!${WORD_CHAR})(?:${unique.join('|')})(?!${WORD_CHAR})`, 'giu');
  return [...fold(text).matchAll(finder)].map((match) => ({ index: match.index, text: match[0] }));
}

/** First-person words (the lexicon's `firstPersonWords`) in the text. */
export function firstPersonMentions(text: string, lexicon: StoryLexicon): { index: number; text: string }[] {
  return nameMentions(text, lexicon.firstPersonWords);
}

/**
 * Whether one mention of the narrator's names stands for the narrator: singular, and not directly after
 * an article, a number or a possessive. "three SecUnits", "a SecUnit" and "our SecUnit" name
 * the class. A mention is plural when only its last word changes under `variantKey` and the singular is
 * one of the narrator's own names.
 */
export function mentionIsNarrator(text: string, index: number, mention: string, narratorKeys: ReadonlySet<string>, lexicon: StoryLexicon): boolean {
  const key = nameKey(mention);
  const singular = variantKey(mention);
  if (narratorKeys.has(singular) && key.split(' ').at(-1) !== singular.split(' ').at(-1)) return false;
  const determiners = DETERMINERS[lexicon.language] ?? DETERMINERS.en;
  const articles = ARTICLES[lexicon.language] ?? ARTICLES.en;
  const initialKey = key.split(' ')[0];
  const initial = /^[\p{L}]+/u.exec(mention)?.[0];
  if (determiners.has(initialKey) && (!articles.includes(initialKey) || initial === initialKey)) return false;
  const before = PREVIOUS_WORD.exec(text.slice(Math.max(0, index - 40), index));
  if (!before) return true;
  const word = fold(before[1]).toLowerCase();
  return !determiners.has(word) && !/(?:'s|s')$/u.test(word) && !isNumberOnly(word, lexicon.numberOnly);
}
