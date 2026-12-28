/** How many settings differ, counting each nested one, so the save bar can say so. */
export function countChanges(before: unknown, after: unknown): number {
  const nested = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!nested(before) || !nested(after)) return JSON.stringify(before) === JSON.stringify(after) ? 0 : 1
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].reduce((sum, key) => sum + countChanges(before[key], after[key]), 0)
}
