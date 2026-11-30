import { escapeRegExp, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { QUOTE_WORDS } from '../../story-guides/pipeline/review-step';
import type { PassageSpan, StoryMergedName } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';

function namePattern(names: readonly StoryMergedName[]): RegExp {
  const alternatives = names.map((name) => escapeRegExp(name.text.replace(/’/gu, "'"))).sort((a, b) => b.length - a.length);
  return new RegExp(`(?<!${WORD_CHAR})(?:${alternatives.join('|')})(?!${WORD_CHAR})`, 'gu');
}

function firstRevealSpan(
  left: readonly RegExpMatchArray[],
  right: readonly RegExpMatchArray[],
  words: readonly RegExpMatchArray[],
  maxWords: number,
) {
  let next = 0;
  let firstWord = 0;
  for (const match of left) {
    const start = match.index!;
    const leftEnd = start + match[0].length;
    while (next < right.length && right[next].index! < leftEnd) next++;
    if (next === right.length) break;
    const end = right[next].index! + right[next][0].length;
    while (firstWord < words.length && words[firstWord].index! + words[firstWord][0].length <= start) firstWord++;
    if ((words[firstWord + Math.floor(maxWords)]?.index ?? Infinity) >= end) return { start, end };
  }
  return undefined;
}

// Upstream's reveal search is private and searches an entire group. The date here belongs to one pair.
export function pairReveal(
  passages: readonly StoryPassage[],
  head: readonly StoryMergedName[],
  member: readonly StoryMergedName[],
  from: number,
  maxWords = QUOTE_WORDS,
): { at: PassageSpan; endOfChapter?: true } | undefined {
  const aPattern = head.length ? namePattern(head) : null;
  const bPattern = member.length ? namePattern(member) : null;
  let fallback: PassageSpan | undefined;
  let fallbackChapter: number | undefined;
  for (const passage of passages) {
    if (passage.chapter < from) continue;
    if (fallbackChapter === undefined || passage.chapter === fallbackChapter) {
      const last = /\S+(?=\s*$)/u.exec(passage.text);
      if (last) {
        fallback = { passage: passage.id, offset: last.index, text: last[0] };
        fallbackChapter = passage.chapter;
      }
    }
    if (!aPattern || !bPattern || maxWords < 1) continue;
    let lineStart = 0;
    for (const line of passage.text.split('\n')) {
      const folded = line.replace(/’/gu, "'");
      const a = [...folded.matchAll(aPattern)];
      const b = [...folded.matchAll(bPattern)];
      if (a.length && b.length) {
        // For either starting name, a later non-overlapping match only extends the quoted span.
        const words = [...line.matchAll(/\S+/gu)];
        const ab = firstRevealSpan(a, b, words, maxWords);
        const ba = firstRevealSpan(b, a, words, maxWords);
        const best = !ab || (ba && (ba.start < ab.start || (ba.start === ab.start && ba.end < ab.end))) ? ba : ab;
        if (best) return { at: { passage: passage.id, offset: lineStart + best.start, text: line.slice(best.start, best.end) } };
      }
      lineStart += line.length + 1;
    }
  }
  return fallback && { at: fallback, endOfChapter: true };
}
