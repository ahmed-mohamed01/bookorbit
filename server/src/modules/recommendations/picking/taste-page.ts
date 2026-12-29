import type { BuiltSection } from '../pipeline/pick-scoring';
import { isTasteRow } from './taste-row-ids';

/** Whether the page made by taste has a row of its own and no fewer different books than the page without tastes. */
export function fillsThePage(byTaste: BuiltSection[], without: BuiltSection[]): boolean {
  const books = (sections: BuiltSection[]) => new Set(sections.flatMap(({ items }) => items.map(({ workKey }) => workKey))).size;
  return byTaste.some(({ id }) => isTasteRow(id)) && books(byTaste) >= books(without);
}
