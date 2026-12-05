/** How many of an entry's other names show before the rest fold away. */
export const NAMES_SHOWN = 4

/** Folding never hides just one name. */
export function canFoldNames(count: number): boolean {
  return count > NAMES_SHOWN + 1
}

/** An entry's other names as shown: the first few, unless open or too few to fold. */
export function foldNames<T>(names: T[], open: boolean): { shown: T[]; hidden: number } {
  if (open || !canFoldNames(names.length)) return { shown: names, hidden: 0 }
  return { shown: names.slice(0, NAMES_SHOWN), hidden: names.length - NAMES_SHOWN }
}
