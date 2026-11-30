import type { ForkStoryGuideTie, StoryGuideAnchor } from '@bookorbit/types';
import { compareAnchors } from '../../../story-guides/fixes/apply-fixes';
import type { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import { anyPlusTieType } from '../fork-tie-types';
import type { PlusEntityTie } from '../plus-ties';
import { compareSpans } from '../member-dates';
import type { composeFictionCards } from './assemble-cards';

type Book = ReturnType<typeof composeFictionCards>;

export function dateTies(
  ties: readonly ForkStoryGuideTie[],
  results: Iterable<{ kept: readonly PlusEntityTie[] }>,
  book: Book,
  keys: ReadonlyMap<number, string>,
  anchors: StoryAnchors,
): ForkStoryGuideTie[] {
  const { index, timeline } = book;
  const earlier = new Set(timeline?.at(-1)?.earlier);
  const shipped = new Map(ties.map((tie) => [tie.key, tie]));
  const ranks = new Map(book.strands?.strands.map(({ id }, rank) => [id, rank]));
  const byTie = new Map<string, { at?: StoryGuideAnchor; strand?: string }[]>();
  const side = (id: number, quote: PlusEntityTie['quote']) => {
    const join = index.joinOf.get(id);
    return keys.get(join && compareSpans(book.order, join.at, quote) <= 0 ? join.into : id);
  };
  for (const { kept } of results) {
    for (const { aEntity, bEntity, type, quote } of kept) {
      let a = side(aEntity, quote);
      let b = side(bEntity, quote);
      if (a === undefined || b === undefined) continue;
      if (anyPlusTieType(type)?.symmetric && a > b) [a, b] = [b, a];
      const key = `${a}|${type}|${b}`;
      if (!shipped.has(key)) continue;
      const evidence = byTie.get(key) ?? [];
      evidence.push({ at: anchors.span(quote) ?? undefined, strand: timeline?.[index.unitOf.get(quote.passage)!]?.strand });
      byTie.set(key, evidence);
    }
  }

  const bySubject = new Map<string, { tie: ForkStoryGuideTie; at: StoryGuideAnchor; rank: number }[]>();
  const dated = ties.map((tie) => {
    const evidence = byTie.get(tie.key);
    const allEarlier = evidence?.length ? evidence.every(({ strand }) => strand && earlier.has(strand)) : tie.earlier;
    const strands = evidence?.every(({ strand }) => strand) ? [...new Set(evidence.map(({ strand }) => strand!))].sort() : tie.strands;
    const result = allEarlier || strands ? { ...tie, ...(allEarlier && { earlier: true as const }), ...(strands && { strands }) } : tie;
    if (tie.type !== 'works_for' && tie.type !== 'lives_at') return result;
    const subject = `${tie.a}|${tie.type}`;
    const sequence = bySubject.get(subject) ?? [];
    for (const { at, strand } of evidence ?? [{ at: tie.at, strand: undefined }]) {
      if (at) sequence.push({ tie: result, at, rank: ranks.get(strand ?? '') ?? 0 });
    }
    bySubject.set(subject, sequence);
    return result;
  });

  const until = new Map<string, StoryGuideAnchor>();
  const compare = (a: { at: StoryGuideAnchor; rank: number }, b: { at: StoryGuideAnchor; rank: number }) =>
    a.rank - b.rank || compareAnchors(a.at, b.at);
  for (const sequence of bySubject.values()) {
    sequence.sort(compare);
    const last = new Set<string>();
    let next: (typeof sequence)[number] | undefined;
    for (const item of sequence.reverse()) {
      if (!last.has(item.tie.key)) {
        last.add(item.tie.key);
        if (next && next.tie.key !== item.tie.key && compare(item, next) < 0 && compareAnchors(next.at, item.tie.at) > 0)
          until.set(item.tie.key, next.at);
      }
      next = item;
    }
  }
  return dated.map((tie) => {
    const end = until.get(tie.key);
    return end ? { ...tie, until: end } : tie;
  });
}
