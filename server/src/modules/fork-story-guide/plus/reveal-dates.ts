import { escapeRegExp, splitWords, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import { QUOTE_WORDS } from '../../story-guides/pipeline/review-step';
import type { PassageSpan, StoryMergedName } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';

function namePattern(names: readonly StoryMergedName[]): RegExp {
  const alternatives = names.map((name) => escapeRegExp(name.text.replace(/’/gu, "'"))).sort((a, b) => b.length - a.length);
  return new RegExp(`(?<!${WORD_CHAR})(?:${alternatives.join('|')})(?!${WORD_CHAR})`, 'gu');
}

// Upstream's reveal search is private and searches an entire group. The date here belongs to one pair.
export function pairReveal(
  passages: readonly StoryPassage[],
  head: readonly StoryMergedName[],
  member: readonly StoryMergedName[],
  from: number,
  maxWords = QUOTE_WORDS,
): { at: PassageSpan; endOfChapter?: true } | undefined {
  const aPattern = namePattern(head);
  const bPattern = namePattern(member);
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
    let lineStart = 0;
    for (const line of passage.text.split('\n')) {
      const folded = line.replace(/’/gu, "'");
      const a = [...folded.matchAll(aPattern)];
      const b = [...folded.matchAll(bPattern)];
      let best: { start: number; end: number } | undefined;
      for (const left of a) {
        for (const right of b) {
          const leftEnd = left.index + left[0].length;
          const rightEnd = right.index + right[0].length;
          if (left.index < rightEnd && right.index < leftEnd) continue;
          const start = Math.min(left.index, right.index);
          const end = Math.max(leftEnd, rightEnd);
          if (splitWords(line.slice(start, end)).length > maxWords) continue;
          if (!best || start < best.start || (start === best.start && end < best.end)) best = { start, end };
        }
      }
      if (best) return { at: { passage: passage.id, offset: lineStart + best.start, text: line.slice(best.start, best.end) } };
      lineStart += line.length + 1;
    }
  }
  return fallback && { at: fallback, endOfChapter: true };
}
