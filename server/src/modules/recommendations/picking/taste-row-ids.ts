export const TASTE_ROW_PREFIX = 'taste:';
export const TASTE_HIGHLY_ID = 'taste-highly';
export const OUTSIDE_USUAL_ID = 'outside-usual';
export const LATELY_ROW_ID = 'taste-lately';
export const MIN_LATELY_PICKS = 4;
export const MIN_TASTE_PICKS = 3;

/** Whether only a build that picks by taste makes this row. */
export function isTasteRow(id: string): boolean {
  return id.startsWith(TASTE_ROW_PREFIX) || id === TASTE_HIGHLY_ID || id === OUTSIDE_USUAL_ID || id === LATELY_ROW_ID;
}

/** `isTasteRow`, or a For you row made by taste, found in a saved page's JSON. */
export const SAVED_TASTE_PAGE_PATTERN = `"id":"(${TASTE_ROW_PREFIX}|(${TASTE_HIGHLY_ID}|${OUTSIDE_USUAL_ID}|${LATELY_ROW_ID})")|"latelyTaste":`;

/** The fewest books a row is shown with: rows made by taste are of the genre kind, which asks for more. */
export function leastItems(id: string, usual: number): number {
  if (id === LATELY_ROW_ID) return MIN_LATELY_PICKS;
  if (id.startsWith(TASTE_ROW_PREFIX)) return MIN_TASTE_PICKS;
  return isTasteRow(id) ? 1 : usual;
}
