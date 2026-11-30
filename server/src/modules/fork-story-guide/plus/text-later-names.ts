import { laterNames, linesUnits, type LineNames } from '../../story-guides/pipeline/lines-step';
import type { StoryMergeResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { TextStepResult } from '../../story-guides/pipeline/text-step';

const WORD = /[\p{L}\p{N}]+/gu;

const words = (text: string) => (text.replace(/’/g, "'").toLowerCase().match(WORD) ?? []).join(' ');

/** Where the book's own text first uses each phrase, as a lines unit; computed once per text. */
function firstTextUnits(text: Pick<TextStepResult, 'chapters' | 'passages'>) {
  const { unitOf } = linesUnits(text);
  const passages = text.passages.map((passage) => ({ unit: unitOf.get(passage.id)!, text: ` ${words(passage.text)} ` }));
  const byWord = new Map<string, number[]>();
  passages.forEach(({ text: normalized }, index) => {
    for (const word of new Set(normalized.split(' '))) {
      if (!word) continue;
      const list = byWord.get(word) ?? [];
      list.push(index);
      byWord.set(word, list);
    }
  });
  const first = new Map<string, number>();
  return (name: string): number => {
    const phrase = words(name);
    let unit = first.get(phrase);
    if (unit === undefined) {
      const needle = ` ${phrase} `;
      const candidates = phrase ? (byWord.get(phrase.split(' ')[0]) ?? []) : [];
      const found = candidates.find((index) => passages[index].text.includes(needle));
      first.set(phrase, (unit = found === undefined ? Infinity : passages[found].unit));
    }
    return unit;
  };
}

/**
 * The later-name check for nonfiction: upstream's later names of the kept terms, less any the book's
 * own text has already used by the end of the unit. An ordinary word that only later becomes an entry
 * is not a spoiler.
 */
export function nonfictionLaterNames() {
  const books = new WeakMap<object, ReturnType<typeof firstTextUnits>>();
  return (index: number, text: Pick<TextStepResult, 'chapters' | 'passages'>, kept: StoryMergeResult, lexicon?: StoryLexicon): LineNames => {
    const first = books.get(text.passages) ?? firstTextUnits(text);
    books.set(text.passages, first);
    const names = laterNames(index, text, kept, lexicon);
    return { ...names, later: names.later.filter(({ text: name }) => first(name) > index) };
  };
}
