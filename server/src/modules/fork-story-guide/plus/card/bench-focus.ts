import { storyGuideKey } from '../../../story-guides/pipeline/assemble-step';
import type { StoryMergeResult, StoryReviewResult } from '../../../story-guides/pipeline/story-guide.types';
import type { cardBookIndex } from './card-step';

export function cardFocus(focus: readonly string[]) {
  const wanted = new Set(focus);
  const cache = new WeakMap<StoryReviewResult, ReturnType<typeof select>>();
  function select(merge: StoryMergeResult, { unitOf, joinOf, links }: ReturnType<typeof cardBookIndex>) {
    const first = new Map<number, number>();
    for (const { id, name, names } of merge.entities) {
      if (wanted.has(storyGuideKey(name))) first.set(id, 0);
      for (const alias of names) {
        if (!wanted.has(alias.text.toLowerCase()) && !wanted.has(alias.key)) continue;
        const unit = unitOf.get(alias.at.passage) ?? Infinity;
        if (unit < (first.get(id) ?? Infinity)) first.set(id, unit);
      }
    }
    for (const { member, into, unit } of joinOf.values()) {
      const match = Math.max(first.get(member) ?? Infinity, unit);
      if (match < (first.get(into) ?? Infinity)) first.set(into, match);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const { guise, of } of links) {
        const match = Math.min(first.get(guise) ?? Infinity, first.get(of) ?? Infinity);
        for (const id of [guise, of]) {
          if (match >= (first.get(id) ?? Infinity)) continue;
          first.set(id, match);
          changed = true;
        }
      }
    }
    const direct = (id: number, unit: number) => (first.get(id) ?? Infinity) <= unit;
    return {
      ids: [...first].sort(([a], [b]) => a - b),
      world: direct,
      portrait: direct,
      people(id: number, unit: number) {
        const head = joinOf.get(id)?.into;
        return direct(id, unit) || (head !== undefined && direct(head, unit));
      },
    };
  }
  return (merge: StoryMergeResult, review: StoryReviewResult, index: ReturnType<typeof cardBookIndex>) => {
    if (!wanted.size) return undefined;
    let selection = cache.get(review);
    if (!selection) cache.set(review, (selection = select(merge, index)));
    return selection;
  };
}
