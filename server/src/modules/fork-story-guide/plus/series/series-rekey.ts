import { storyGuideTieType, type StoryGuideName } from '@bookorbit/types';
import { compareAnchors } from '../../../story-guides/fixes/apply-fixes';
import type { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import type { StoryMergeResult, StoryReviewResult } from '../../../story-guides/pipeline/story-guide.types';
import type { SeriesIdentity } from './series-identity';
import { anyPlusTieType } from '../fork-tie-types';
import type { PlusStoryGuidePayload } from '../passage-count';

export function rekeySeries(payload: PlusStoryGuidePayload, entries: ReadonlyMap<string, { key: string; since: number }>): PlusStoryGuidePayload {
  const key = (value: string) => entries.get(value)?.key ?? value;
  const entry = <T extends { key: string }>(item: T) => ({ ...item, ...entries.get(item.key) });
  const remap = <T>(record: Record<string, T>, map: (value: string) => string = key) =>
    Object.fromEntries(Object.entries(record).map(([id, value]) => [map(id), value]));
  const chronicle = payload.chronicle;
  return {
    ...payload,
    entities: payload.entities.map((entity) => ({
      ...entry(entity),
      joins: entity.joins.map(entry),
      ...(entity.guise && { guise: { ...entity.guise, of: entity.guise.of.map((link) => ({ ...link, key: key(link.key) })) } }),
    })),
    ties: payload.ties.map((tie) => {
      let [a, b] = [key(tie.a), key(tie.b)];
      if ((anyPlusTieType(tie.type) ?? storyGuideTieType(tie.type))?.symmetric && a > b) [a, b] = [b, a];
      return { ...tie, a, b, key: `${a}|${tie.type}|${b}` };
    }),
    ...(payload.events && {
      events: payload.events.map((event) => ({ ...event, who: event.who.map(key), ...(event.where && { where: key(event.where) }) })),
    }),
    ...(payload.links && {
      links: payload.links.map((link) => {
        const [a, b] = [key(link.a), key(link.b)].sort();
        return { ...link, a, b };
      }),
    }),
    ...(chronicle && {
      chronicle: {
        ...chronicle,
        entities: remap(chronicle.entities),
        ...(chronicle.joins && { joins: remap(chronicle.joins) }),
        ...(chronicle.pairs && { pairs: remap(chronicle.pairs, (pair) => pair.split('|').map(key).sort().join('|')) }),
      },
    }),
  };
}

export function seriesKeys(
  payload: PlusStoryGuidePayload,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  mapping: SeriesIdentity,
  anchors: StoryAnchors,
  position: number,
) {
  const casts = new Map<string, typeof review.cast>();
  for (const entry of review.cast) {
    const name = merge.entities[entry.id].name;
    const group = casts.get(name) ?? [];
    group.push(entry);
    casts.set(name, group);
  }
  const ledger = new Map(
    mapping.ledger.flatMap(({ key, first, joins }) => [[key, first] as const, ...joins.map((join) => [join.key, join.first] as const)]),
  );
  const rekeys = new Map<string, { key: string; since: number }>();
  const used = new Set<number>();
  const bestMatch = (entry: { name: string; names: StoryGuideName[] }, candidates: readonly number[]) => {
    const available = candidates.filter((id) => !used.has(id) && merge.entities[id].name === entry.name);
    if (available.length <= 1) return available[0];
    return (
      available.find((id) =>
        merge.entities[id].names.some(({ at, text }) => {
          const anchor = anchors.span(at);
          return anchor && entry.names.some((name) => name.text === text && compareAnchors(name.at, anchor) === 0);
        }),
      ) ?? available[0]
    );
  };
  const assign = (from: string, id: number) => {
    const key = mapping.keys[id];
    if (!key) return;
    used.add(id);
    rekeys.set(from, { key, since: ledger.get(key) ?? position });
  };
  for (const entity of payload.entities) {
    const options = casts.get(entity.name) ?? [];
    const id = bestMatch(
      entity,
      options.map((item) => item.id),
    );
    if (id === undefined) continue;
    assign(entity.key, id);
    const members = options.find((entry) => entry.id === id)?.members ?? [];
    for (const join of entity.joins) {
      const member = bestMatch(join, members);
      if (member !== undefined) assign(join.key, member);
    }
  }
  return rekeys;
}
