import { nameKey } from '../../story-guides/pipeline/name-text';
import type { StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';

const numbered = /^(\p{L}[\p{L}\p{M}-]*) (\p{Nd}+)$/u;
const singleLetter = /^\p{L}\p{M}*$/u;

export function junkNameFilter(names: Iterable<string>): (name: string) => boolean {
  const firstNumber = new Map<string, string>();
  const repeated = new Set<string>();
  for (const name of names) {
    const match = numbered.exec(nameKey(name));
    if (!match) continue;
    const [, head, number] = match;
    const value = number.replace(/^0+(?=\d)/u, '');
    const first = firstNumber.get(head);
    if (first === undefined) firstNumber.set(head, value);
    else if (value !== first) repeated.add(head);
  }
  return (name) => {
    const key = nameKey(name);
    const match = numbered.exec(key);
    return singleLetter.test(key) || (match !== null && repeated.has(match[1]));
  };
}

export function filterJunkNames(names: ReadonlyMap<string, StoryNamesResult>, nonfiction = false): Map<string, StoryNamesResult> {
  const check = (entry: StoryNamesResult['entries'][number]) => !nonfiction || entry.kind === 'character';
  const junk = junkNameFilter(Array.from(names.values()).flatMap((result) => result.entries.filter(check).map((entry) => entry.name)));
  return new Map(
    Array.from(names, ([id, result]) => [
      id,
      {
        ...result,
        narrator: result.narrator && !junk(result.narrator) ? result.narrator : null,
        entries: result.entries
          .filter((entry) => !check(entry) || !junk(entry.name))
          .map((entry) =>
            !check(entry)
              ? entry
              : {
                  ...entry,
                  aliases: entry.aliases.filter((alias) => !junk(alias)),
                },
          ),
      },
    ]),
  );
}
