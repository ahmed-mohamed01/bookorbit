import { nameKey, splitWords } from '../../story-guides/pipeline/name-text';
import { entityKind } from '../../story-guides/pipeline/merge-step';
import type { StoryMergedEntity, StoryMergeResult } from '../../story-guides/pipeline/story-guide.types';

export function variantKey(name: string): string {
  return nameKey(name)
    .replace(/^(?:the|an?) /u, '')
    .replace(/magi$/u, 'mage')
    .replace(/([^aeiou\W])ies$/u, '$1y')
    .replace(/(ss|sh|ch|x|zz)es$/u, '$1')
    .replace(/(?<=[\p{L}]{3})(?<![siu])s$/u, '');
}

export function uniqueShortNamePairs<T extends { name: string }>(characters: readonly T[]): [T, T][] {
  const edges = new Map<string, T | null>();
  for (const character of characters) {
    const words = splitWords(nameKey(character.name));
    if (words.length < 2) continue;
    for (const key of new Set([words[0], words.at(-1)!])) edges.set(key, edges.has(key) ? null : character);
  }
  return characters.flatMap((character) => {
    const words = splitWords(nameKey(character.name));
    const full = words.length === 1 ? edges.get(words[0]) : undefined;
    return full ? [[character, full]] : [];
  });
}

export function variantPairs(merge: StoryMergeResult): [number, number][] {
  const groups = new Map<string, number>();
  const pairs: [number, number][] = [];
  const characters: StoryMergedEntity[] = [];
  for (const entity of merge.entities) {
    const kind = entityKind(entity);
    if (kind === 'character') {
      characters.push(entity);
      continue;
    }
    const key = `${kind}:${variantKey(entity.name)}`;
    const other = groups.get(key);
    if (other === undefined) groups.set(key, entity.id);
    else pairs.push([other, entity.id]);
  }
  for (const [short, full] of uniqueShortNamePairs(characters)) pairs.push([short.id, full.id]);
  return pairs;
}
