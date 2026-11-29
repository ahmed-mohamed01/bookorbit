import type { ForkStoryGuidePayload } from '@bookorbit/types';
import { nameKey } from '../../story-guides/pipeline/name-text';
import type { StoryMergeResult, StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';

export type PlusStoryGuidePayload = Omit<ForkStoryGuidePayload, 'entities'> & {
  entities: (ForkStoryGuidePayload['entities'][number] & { passageCount?: number })[];
};

export function passageCounts(merge: StoryMergeResult, review: StoryReviewResult): Map<string, number> {
  return new Map(review.cast.map((cast) => [nameKey(cast.name), new Set(cast.members.flatMap((id) => merge.entities[id].passages)).size]));
}
