import type { ForkStoryGuideOrigin, ForkStoryGuideSeen, StoryGuideAnchor } from '@bookorbit/types';
import type { StoryChapter } from '../../../story-guides/pipeline/text-step';
import type { CardFact } from '../card/card-state';

export function seriesOrigin(
  book: number,
  chapter: Pick<StoryChapter, 'number'> & { title?: string | null },
  at: StoryGuideAnchor,
): ForkStoryGuideOrigin {
  return { book, chapter: chapter.title || `ch. ${chapter.number}`, at };
}

export function seriesSeen(
  fact: CardFact,
  origin: ForkStoryGuideOrigin | undefined,
  at: (unit: number) => ForkStoryGuideOrigin | undefined,
): ForkStoryGuideSeen | undefined {
  if (!fact.seen) return undefined;
  const { previous, units } = fact.seen;
  const first = previous?.first ?? origin ?? at(fact.from);
  if (!first) return undefined;
  return {
    first,
    count: previous?.count ?? 0,
    latest: previous?.latest ?? [],
    current: units.flatMap((unit) => at(unit) ?? []),
  };
}
