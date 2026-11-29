import type { StoryMergeResult, StoryReviewResult } from '../../../story-guides/pipeline/story-guide.types';
import type { TextStepResult } from '../../../story-guides/pipeline/text-step';
import type { PlusMergeResult } from '../plus-merge';
import type { PlusReviewResult } from '../plus-review';

export function guiseRows(
  text: TextStepResult,
  merge: StoryMergeResult,
  review: StoryReviewResult,
  unitOf: ReadonlyMap<string, number>,
  lastByChapter: ReadonlyMap<number, number>,
) {
  const guises = (merge as PlusMergeResult).guises ?? [];
  const links = ((review as PlusReviewResult).guiseLinks ?? []).map((link) => ({
    ...link,
    unit: (link.endOfChapter ? lastByChapter.get(link.chapter) : unitOf.get(link.at.passage))!,
  }));
  const chapters = new Map(text.passages.map(({ id, chapter }) => [id, chapter]));
  const marks = new Map(
    guises.flatMap(({ entity, type, fromChapter }) => {
      const own = links.filter(({ guise }) => guise === entity);
      const first = merge.entities[entity].first;
      const firstUnit = unitOf.get(first)!;
      const from =
        type === 'invented' || (type === 'role' && !own.length)
          ? fromChapter > chapters.get(first)!
            ? lastByChapter.get(fromChapter)
            : firstUnit
          : Math.min(...own.map(({ unit }) => unit));
      return from === undefined || !Number.isFinite(from) ? [] : [[entity, { type, from, firstUnit, links: own }] as const];
    }),
  );
  const name = (id: number, unit: number) => {
    const entity = merge.entities[id];
    const names = entity.names.filter(({ at }) => unitOf.get(at.passage)! <= unit);
    return { id, name: names.find(({ text }) => text === entity.name)?.text ?? names[0]?.text ?? entity.name, names: names.map(({ text }) => text) };
  };
  function row(id: number, unit: number) {
    const mark = marks.get(id);
    const guise =
      mark && mark.from <= unit && mark.type !== 'role'
        ? {
            type: mark.type,
            of: mark.links.filter((link) => link.unit <= unit).map(({ of }) => name(of, unit)),
            revealed: mark.type === 'persona' && mark.from === unit && mark.firstUnit < unit,
            starts: mark.from === unit,
          }
        : undefined;
    const identities = links.flatMap(({ guise, of, unit: from }) =>
      of === id && from <= unit && marks.get(guise)?.type === 'persona' ? [name(guise, unit)] : [],
    );
    return { ...(guise && { guise }), ...(identities.length && { identities }) };
  }
  return { row, marks, links, invented: new Set(guises.filter(({ type }) => type === 'invented').map(({ entity }) => entity)) };
}
