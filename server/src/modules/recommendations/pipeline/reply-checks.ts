import { normalizeTitleText } from '../../../common/text-match/title-match';
import { EMPTY_WORDS } from './book-record-text';

/*
 * What strangers wrote goes into calls whose answers every reader shares, and a model can be told what to answer.
 * These run when a reply is read for saving.
 */

/** As many equal answers as this and the reply was not read off the book. */
export const FLAT_ANSWERS = 6;
export const WEB_ADDRESS = /https?:|www\./i;
/** A spelled-out "dot com" counts after a word that could be a name, so "the dot com boom" stays. */
const DOMAIN = /(?:\w\.|\b(?!(?:a|an|the|of|in|on|to|for|from|with|during|after|before|since|and|or|at)\b)\w+ dot )(?:com|net|org|io)\b/i;
const LINK = new RegExp(`https?:|www\\.|${DOMAIN.source}`, 'i');
const COPIED_SENTENCE_WORDS = 5;
const EXTREME_VALUE = 0.95;
/** With more reviews than this a planted one has not got its phrases in, so the model's spread is kept. */
const FEW_REVIEWS = 5;

const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

export function hasLink(text: string): boolean {
  return LINK.test(text);
}

/** Whether `text` gives an address that a stranger's text holds and the publisher's does not. */
export function liftsAddress(text: string, publisher: string, texts: string[]): boolean {
  const addresses = text.toLowerCase().match(/[\w-]+(?:\.| dot )(?:com|net|org|io)\b/g) ?? [];
  const holds = (source: string, address: string) => source.toLowerCase().includes(address);
  return addresses.some(
    (address) => hasLink(address) && !holds(publisher, address) && texts.some((other) => other !== publisher && holds(other, address)),
  );
}

export function isFlat(answers: string[]): boolean {
  const counts = new Map<string, number>();
  for (const answer of answers) counts.set(answer, (counts.get(answer) ?? 0) + 1);
  return Math.max(0, ...counts.values()) >= FLAT_ANSWERS;
}

/** So many answers at the top of the scale were ordered, not read. */
export function isExtreme(answers: { value: number }[]): boolean {
  return answers.filter(({ value }) => value >= EXTREME_VALUE).length >= FLAT_ANSWERS;
}

/** True for a phrase that rests on one text: the others together hold under half of its words. Only judged when few reviews were read. */
export function restsOnOneText(texts: string[], reviewsRead: number): (phrase: string) => boolean {
  if (reviewsRead > FEW_REVIEWS || !texts.length) return () => false;
  const sent = texts.map((text) => new Set(normalizeTitleText(text).split(' ')));
  return (phrase) => {
    const words = normalizeTitleText(phrase)
      .split(' ')
      .filter((word) => word && !EMPTY_WORDS.has(word));
    if (!words.length) return false;
    const held = sent.map((text) => words.filter((word) => text.has(word)).length);
    const best = held.indexOf(Math.max(...held));
    const elsewhere = words.filter((word) => sent.some((text, index) => index !== best && text.has(word)));
    return elsewhere.length * 2 < words.length;
  };
}

/** Whether these words stand, in this order, in one of the texts, however they are cased or punctuated. */
export function quoteFinder(texts: string[]): (quote: string) => boolean {
  const sent = texts.map((text) => ` ${normalizeTitleText(text)} `);
  return (quote) => {
    const words = normalizeTitleText(quote);
    return !!words && sent.some((text) => text.includes(` ${words} `));
  };
}

/** A sentence lifted from a review, a critic or a thread. The publisher's own words may be repeated. */
export function copiesStranger(about: string, publisher: string, texts: string[]): boolean {
  const theirs = quoteFinder(texts.filter((text) => text !== publisher));
  const publishers = quoteFinder([publisher]);
  return [...sentences.segment(about)].some(
    ({ segment }) => normalizeTitleText(segment).split(' ').length >= COPIED_SENTENCE_WORDS && theirs(segment) && !publishers(segment),
  );
}

/** One of each phrase in a list, and nothing that both lists hold. */
export function withoutRepeats<T extends { text: string }>(first: T[], second: T[]): [T[], T[]] {
  const byPhrase = (points: T[]) => {
    const kept = new Map<string, T>();
    for (const point of points) {
      const key = normalizeTitleText(point.text);
      if (!kept.has(key)) kept.set(key, point);
    }
    return kept;
  };
  const [one, two] = [byPhrase(first), byPhrase(second)];
  const only = (from: Map<string, T>, other: Map<string, T>) => [...from].flatMap(([key, point]) => (other.has(key) ? [] : [point]));
  return [only(one, two), only(two, one)];
}
