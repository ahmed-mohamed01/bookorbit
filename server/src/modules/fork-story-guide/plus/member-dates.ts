import { ownWords } from '../../story-guides/pipeline/name-text';
import { firstSighting } from '../../story-guides/pipeline/review-step';
import type { StoryLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { PassageSpan, StoryMergedEntity } from '../../story-guides/pipeline/story-guide.types';

export function compareSpans(order: ReadonlyMap<string, number>, a: PassageSpan, b: PassageSpan): number {
  return order.get(a.passage)! - order.get(b.passage)! || a.offset - b.offset;
}

export function laterSighting(a: StoryMergedEntity, b: StoryMergedEntity, order: ReadonlyMap<string, number>): PassageSpan {
  const first = firstSighting(a, order);
  const second = firstSighting(b, order);
  return compareSpans(order, first, second) >= 0 ? first : second;
}

export function containedName(a: string, b: string, lexicon: StoryLexicon): boolean {
  const names = [ownWords(a, lexicon), ownWords(b, lexicon)].sort((left, right) => left.length - right.length);
  const [short, full] = names;
  return short.length > 0 && short.length < full.length && full.some((_, start) => short.every((word, i) => word === full[start + i]));
}
