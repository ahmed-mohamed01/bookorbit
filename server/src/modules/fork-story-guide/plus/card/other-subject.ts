import type { StoryMergeResult } from '../../../story-guides/pipeline/story-guide.types';
import { countDrop, type CardRow, type DropCounts } from './card-state';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// A chapter about someone without a row of their own can lead the model to write that person
// onto the only row it was given. A line or intro that opens with another person's name is about them.
export function dropOtherSubjects(
  answer: readonly unknown[],
  rows: readonly CardRow[],
  merge: StoryMergeResult,
  isCharacter: (id: number) => boolean,
  route: (id: number) => number,
  dropped: DropCounts,
): unknown[] {
  const spellings = merge.entities
    .filter(({ id }) => isCharacter(id))
    .flatMap(({ id, name, names }) => [name, ...names.map(({ text }) => text)].filter((text) => text.length > 2).map((text) => ({ id, text })));
  const byRow = new Map(rows.map((row) => [row.id, row]));
  return answer.map((item) => {
    const entry = item && typeof item === 'object' ? (item as Record<string, unknown>) : undefined;
    const row = typeof entry?.id === 'number' ? byRow.get(entry.id) : undefined;
    const text = [entry?.line, entry?.intro].find((value): value is string => typeof value === 'string' && value.trim() !== '');
    if (!row || !text) return item;
    const own = new Set([
      row.id,
      ...(row.joined ?? []).map(({ id }) => id),
      ...(row.guise?.of ?? []).map(({ id }) => id),
      ...(row.identities ?? []).map(({ id }) => id),
    ]);
    const opening = new Set(
      spellings.filter(({ text: spelling }) => new RegExp(`^${escape(spelling)}(?![\\p{L}\\p{N}'’])`, 'iu').test(text.trim())).map(({ id }) => id),
    );
    if (!opening.size || [...opening].some((id) => own.has(id) || own.has(route(id)))) return item;
    countDrop(dropped, 'other-subject');
    return { id: row.id };
  });
}
