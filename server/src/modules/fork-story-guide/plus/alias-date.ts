import { nameKey } from '../../story-guides/pipeline/name-text';
import type { StoryMergedEntity, StoryMergedName } from '../../story-guides/pipeline/story-guide.types';

export function sharedAlias(head: StoryMergedEntity, member: StoryMergedEntity, evidence: readonly StoryMergedName[][]): StoryMergedName[] {
  const headKey = nameKey(head.name);
  const memberKey = nameKey(member.name);
  if (headKey === memberKey) return [];
  return [...evidence[head.id].filter((name) => name.key === memberKey), ...evidence[member.id].filter((name) => name.key === headKey)];
}
