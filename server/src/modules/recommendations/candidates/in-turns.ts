/** The first of each list, then the second of each, and so on, so that a long list does not hold up a short one. */
export function inTurns<T>(lists: readonly (readonly T[])[]): T[] {
  const longest = Math.max(0, ...lists.map(({ length }) => length));
  const taken: T[] = [];
  for (let place = 0; place < longest; place++) for (const list of lists) if (place < list.length) taken.push(list[place]);
  return taken;
}
