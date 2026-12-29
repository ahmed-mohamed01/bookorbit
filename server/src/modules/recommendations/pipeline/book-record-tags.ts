/** Imported StoryGraph answers: readers' yes and no to one question arrive as two tags. */
const OPPOSITES = [
  ['diverse characters', 'not diverse characters'],
  ['loveable characters', 'unloveable characters'],
  ['strong character development', 'weak character development'],
  ['character driven', 'plot driven'],
] as const;
const SAYS_NOTHING = 'a mix driven';
const LEAD_READERS = 5;
const LEAD_TIMES = 3;

/** Lower-case tags without both sides of a contradiction. With reader counts, the side with a clear lead stays. */
export function withoutOpposites(tags: string[], counts?: ReadonlyMap<string, number>): string[] {
  const given = new Set(tags);
  const dropped = new Set<string>([SAYS_NOTHING]);
  for (const [left, right] of OPPOSITES) {
    if (!given.has(left) || !given.has(right)) continue;
    if (!leads(counts?.get(left), counts?.get(right))) dropped.add(left);
    if (!leads(counts?.get(right), counts?.get(left))) dropped.add(right);
  }
  return tags.filter((tag) => !dropped.has(tag));
}

function leads(count = 0, other = 0): boolean {
  return count >= LEAD_READERS && count >= LEAD_TIMES * other;
}
