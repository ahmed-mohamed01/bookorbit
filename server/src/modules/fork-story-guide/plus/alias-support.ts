import { nameKey } from '../../story-guides/pipeline/name-text';
import type { StoryMergedEntity, StoryMergeResult, StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';

export function pruneAliases(merge: StoryMergeResult, names: ReadonlyMap<string, StoryNamesResult>): StoryMergedEntity[] {
  const counts = merge.entities.map(() => new Map<string, number>());
  for (const [passage, result] of names) {
    const placement = merge.placement[passage];
    if (!placement) continue;
    const seen = new Map<number, Set<string>>();
    for (const entry of result.entries) {
      const id = placement[nameKey(entry.name)];
      if (id === undefined) continue;
      const keys = seen.get(id) ?? new Set<string>();
      for (const name of [entry.name, ...entry.aliases]) keys.add(nameKey(name));
      seen.set(id, keys);
    }
    for (const [id, keys] of seen) for (const key of keys) counts[id].set(key, (counts[id].get(key) ?? 0) + 1);
  }

  const primary = new Map(merge.entities.map((entity) => [nameKey(entity.name), entity.id]));
  const winners = new Map<string, { id: number; count: number }>();
  const support = (id: number, key: string) => counts[id].get(key) ?? 0;
  for (const entity of merge.entities) {
    for (const { key } of entity.names) {
      const count = support(entity.id, key);
      const previous = winners.get(key);
      if (!previous || count > previous.count || (count === previous.count && primary.get(key) === entity.id)) {
        winners.set(key, { id: entity.id, count });
      }
    }
  }
  return merge.entities.map((entity) => ({
    ...entity,
    names: entity.names.filter(({ key }) => {
      const owner = primary.get(key);
      if (owner === entity.id) return true;
      return winners.get(key)?.id === entity.id && (owner === undefined || support(entity.id, key) > 1);
    }),
  }));
}
