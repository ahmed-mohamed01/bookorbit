import { DAY_MS, MAX_PICKS_PER_SECTION } from '../discover.constants';
import type { BuiltItem, BuiltSection } from '../pipeline/pick-scoring';
import type { ReadingRow } from '../pipeline/seed-selection';
import { allowsReadingEvidence } from '../pipeline/anchors';
import { sameWork, workKey } from '../pipeline/work-identity';
import { differentKinds, likeness, type LikenessScale } from '../tastes/book-match';
import { shortTitle } from '../tastes/match-text';
import { sameSeries } from '../tastes/taste-books';
import { type FitBook } from '../tastes/taste-fit';
import { FIT_FLOOR_ALONE, FIT_MARGIN } from '../tastes/taste-constants';
import type { FitBooks } from '../tastes/reader-tastes.service';
import { FIT_RANGE } from './picking-constants';
import { LATELY_ROW_ID, MIN_LATELY_PICKS, TASTE_HIGHLY_ID, TASTE_ROW_PREFIX } from './taste-row-ids';

// A quarter read is enough to register interest; opening a book only sets its status.
export const LATELY_PROGRESS = 25;
// Three months allows for slow readers without folding their older tastes into this signal.
const LATELY_DAYS = 90;
const MAX_RECENT_BOOKS = 5;
const MIN_RECENT_BOOKS = 2;
// Lose a little per place so the latest book can win a close match without dominating the rest.
const LATELY_DECAY = 0.08;
// At most a fifth of the full pick score. The fit and backing tests have already run.
const LATELY_WEIGHT = 0.2;
// Likenesses within this width are treated as near ties in a Next after row.
const NEXT_AFTER_TIE = 0.1;
const PICKS_PER_RECENT_BOOK = 2;

export type LatelyItem = BuiltItem & { latelyScore?: number; latelyTaste?: number };

export function latelyBooks(
  rows: readonly ReadingRow[],
  dismissed: (row: ReadingRow) => boolean,
  now: Date,
  progressAt?: ReadonlyMap<number, Date>,
): ReadingRow[] {
  const end = now.getTime();
  const start = end - LATELY_DAYS * DAY_MS;
  const seen: ReadingRow[] = [];
  const recent = rows.flatMap((row) => {
    const { status, finishedAt, lastSessionAt, progress, bookId } = row;
    if (status === 'abandoned' || !allowsReadingEvidence(row)) return [];
    const finished = (status === 'read' || status === 'rereading') && finishedAt ? finishedAt.getTime() : -Infinity;
    const active =
      status === 'read' || finished > -Infinity || (progress ?? 0) > LATELY_PROGRESS
        ? Math.max(lastSessionAt?.getTime() ?? -Infinity, progressAt?.get(bookId)?.getTime() ?? -Infinity)
        : -Infinity;
    const at = Math.max(finished, active);
    return at >= start && at <= end ? [{ row, at }] : [];
  });
  recent.sort((a, b) => b.at - a.at || a.row.bookId - b.row.bookId);
  for (const { row } of recent) {
    if (dismissed(row) || seen.some((other) => sameWork(other, row) || sameSeries(other, row))) continue;
    seen.push(row);
    if (seen.length === MAX_RECENT_BOOKS) break;
  }
  return seen.length >= MIN_RECENT_BOOKS ? seen : [];
}

export function latelyMatch(a: FitBook | undefined, b: FitBook | undefined, scale: LikenessScale): number | null {
  if (!a || !b || b.point.known === 'blurb' || a.point.known === 'blurb' || a.key === b.key || sameSeries(a, b) || differentKinds(a.point, b.point))
    return null;
  return likeness(a.point, b.point, scale).total;
}

export function latelyBonus(fit: readonly (number | null)[]): number {
  const best = Math.max(0, ...fit.map((near, index) => Math.max(0, near ?? 0) * (1 - index * LATELY_DECAY)));
  return LATELY_WEIGHT * Math.min(1, best / FIT_RANGE);
}

/** A single book uses the same fit floor as a taste of one. */
export function closestLately<T>(items: Iterable<T>, near: (item: T) => readonly (number | null)[], sources: number): { item: T; source: number }[] {
  const bySource = Array.from({ length: sources }, () => [] as { item: T; strength: number }[]);
  for (const item of items) {
    let best = -1;
    let strongest = 0;
    for (const [index, strength] of near(item).entries()) {
      if (strength === null || strength < FIT_FLOOR_ALONE + FIT_MARGIN) continue;
      const decayed = strength * (1 - index * LATELY_DECAY);
      if (decayed > strongest) [best, strongest] = [index, decayed];
    }
    if (best < 0) continue;
    const closest = bySource[best];
    closest.push({ item, strength: strongest });
    closest.sort((a, b) => b.strength - a.strength);
    if (closest.length > PICKS_PER_RECENT_BOOK) closest.pop();
  }
  const result: { item: T; source: number }[] = [];
  for (let pass = 0; pass < PICKS_PER_RECENT_BOOK; pass++) {
    for (const [source, candidates] of bySource.entries()) {
      const next = candidates[pass];
      if (next && result.length < MAX_PICKS_PER_SECTION) result.push({ item: next.item, source });
    }
  }
  return result;
}

export function latelySections(sections: BuiltSection[], recent: ReadingRow[], fit: FitBooks, extra: BuiltItem[] = []): BuiltSection[] {
  const sources = recent.map((row) => fit.books.get(workKey(row)));
  if (sources.filter((source) => source?.point.readers && source.point.known !== 'blurb').length < MIN_RECENT_BOOKS) return sections;
  const matches = new Map<string, (number | null)[]>();
  const near = (item: BuiltItem) => {
    const key = workKey(item);
    let found = matches.get(key);
    if (!found) {
      found = sources.map((source) => latelyMatch(source, fit.books.get(key), fit.scale));
      matches.set(key, found);
    }
    return found;
  };
  const bonus = (item: BuiltItem) => latelyBonus(near(item));
  const score = (item: LatelyItem) =>
    (item.latelyScore ?? Object.values(item.score ?? {}).reduce((sum, { points }) => sum + points, 0)) / 100 + bonus(item);
  const tasteRows = sections.filter(({ id }) => id.startsWith(TASTE_ROW_PREFIX));
  // Only books already admitted to a taste or to Highly recommended can lead this row.
  const choices = new Map<string, BuiltItem>();
  for (const row of sections) {
    if (row.kind === 'for_you' || row.id === TASTE_HIGHLY_ID || row.id === LATELY_ROW_ID || row.id.startsWith(TASTE_ROW_PREFIX)) {
      for (const item of row.items) if (!choices.has(item.workKey)) choices.set(item.workKey, item);
    }
  }

  for (const item of extra) if (!choices.has(item.workKey)) choices.set(item.workKey, item);

  const rank = (section: BuiltSection): BuiltSection => {
    if (section.kind === 'because_you_read') {
      const seed = section.items[0]?.seed;
      const anchor = seed && fit.books.get(workKey(seed));
      if (!anchor) return section;
      const byAnchor = section.items.map((item) => ({ item, near: latelyMatch(anchor, fit.books.get(workKey(item)), fit.scale) ?? -Infinity }));
      byAnchor.sort((a, b) => b.near - a.near);
      // Compare against the best of each band to keep the tie rule transitive.
      const items: BuiltItem[] = [];
      for (let index = 0; index < byAnchor.length;) {
        const start = index++;
        while (
          index < byAnchor.length &&
          (byAnchor[start].near === byAnchor[index].near || byAnchor[start].near - byAnchor[index].near <= NEXT_AFTER_TIE)
        )
          index++;
        items.push(
          ...byAnchor
            .slice(start, index)
            .sort((a, b) => bonus(b.item) - bonus(a.item))
            .map(({ item }) => item),
        );
      }
      return { ...section, items };
    }
    if (section.kind !== 'for_you' && section.kind !== 'lighter' && !section.id.startsWith(TASTE_ROW_PREFIX)) return section;
    if (!section.items.some((item) => bonus(item) > 0)) return section;
    const items = section.items as LatelyItem[];
    if (section.kind === 'for_you' && items.every(({ latelyTaste }) => latelyTaste !== undefined)) {
      const byTaste = new Map<number, LatelyItem[]>();
      for (const item of items) {
        const slots = byTaste.get(item.latelyTaste!) ?? [];
        slots.push(item);
        byTaste.set(item.latelyTaste!, slots);
      }
      for (const slots of byTaste.values()) slots.sort((a, b) => score(b) - score(a));
      return { ...section, items: items.map(({ latelyTaste }) => byTaste.get(latelyTaste!)!.shift()!) };
    }
    return { ...section, items: [...items].sort((a, b) => score(b) - score(a)) };
  };
  const orderedTastes = tasteRows
    .map((row) => ({ row: rank(row), boost: Math.max(0, ...row.items.slice(0, MIN_LATELY_PICKS).map(bonus)) }))
    .sort((a, b) => b.boost - a.boost)
    .map(({ row }) => row);
  const ordered = sections
    .filter(({ id }) => id !== LATELY_ROW_ID)
    .map((row) => (row.id.startsWith(TASTE_ROW_PREFIX) ? orderedTastes.shift()! : rank(row)));

  const closest = closestLately(choices.values(), near, sources.length);
  const items = closest.map(({ item }) => item);
  const names = new Set(closest.map(({ source }) => recent[source]));
  if (items.length >= MIN_LATELY_PICKS) {
    const named = [...names].slice(0, 2);
    const titles = named.map(({ title }) => shortTitle(title)).join(' and ');
    const highly = ordered.findIndex(({ id }) => id === TASTE_HIGHLY_ID);
    const after = highly >= 0 ? highly : ordered.findIndex(({ kind }) => kind === 'for_you');
    ordered.splice(after + 1, 0, {
      id: LATELY_ROW_ID,
      kind: 'genre',
      title: 'In the mood for now',
      subtitle: `Close to ${titles}, which you read lately`,
      names: named.map(({ title, authors, audibleId }) => ({ title, authors, audibleId })),
      items,
    });
  }
  return ordered.length === sections.length && ordered.every((row, index) => row === sections[index]) ? sections : ordered;
}
