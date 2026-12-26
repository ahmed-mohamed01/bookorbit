/** Lines of description the closed About box shows. */
export const DESCRIPTION_LINES = 4

/**
 * Whether a description is long enough to need Read more. Decided from the text, not by measuring the
 * rendered box, so the toggle is there on the first paint and the panel never shifts.
 */
export function isLongDescription(text: string | null | undefined): boolean {
  if (!text) return false
  return text.length > 280 || text.split('\n').length > DESCRIPTION_LINES
}
