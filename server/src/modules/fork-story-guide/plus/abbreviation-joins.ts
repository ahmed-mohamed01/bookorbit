import { escapeRegExp, nameKey, straight, WORD_CHAR } from '../../story-guides/pipeline/name-text';
import type { PassageSpan, StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryPassage } from '../../story-guides/pipeline/text-step';

interface AbbreviationMatch {
  abbreviation: string;
  expansion: string;
  at: PassageSpan;
}

export interface AbbreviationJoin {
  abbreviation: number;
  expansion: number;
  at: PassageSpan;
}

function initials(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 1
    ? words
        .map((word) => [...word][0])
        .join('')
        .toLowerCase()
    : '';
}

function abbreviationKey(name: string): string {
  return /^\p{Lu}[\p{L}.]*\p{Lu}[\p{L}.]*$/u.test(name) ? nameKey(name) : '';
}

export function findAbbreviations(passages: readonly StoryPassage[], names: ReadonlyMap<string, StoryNamesResult>): Map<string, AbbreviationMatch> {
  const known = new Map<string, string>();
  for (const { entries } of names.values()) {
    for (const { name, aliases } of entries) {
      for (const label of [name, ...aliases]) known.set(nameKey(label), label);
    }
  }
  const expansions = new Map<string, { key: string; suffix: RegExp }[]>();
  for (const [key, name] of known) {
    const short = initials(name);
    if (!known.has(short)) continue;
    const suffix = new RegExp(`(?<!${WORD_CHAR})${key.split(' ').map(escapeRegExp).join('[ \\t]+')}[ \\t]*$`, 'iu');
    const candidates = expansions.get(short) ?? [];
    candidates.push({ key, suffix });
    expansions.set(short, candidates);
  }
  const found = new Map<string, AbbreviationMatch>();
  for (const { id, text } of passages) {
    for (const parens of text.matchAll(/\(([^()\n]+)\)/gu)) {
      const inside = parens[1].trim();
      const short = abbreviationKey(inside);
      const before = text.slice(0, parens.index);
      let abbreviation: string;
      let expansion: string;
      let offset: number;
      if (short && expansions.has(short)) {
        if (found.has(short)) continue;
        let longest: { key: string; offset: number } | undefined;
        const prefix = straight(before);
        for (const { key, suffix } of expansions.get(short)!) {
          const hit = suffix.exec(prefix);
          if (hit && (!longest || hit.index < longest.offset)) longest = { key, offset: hit.index };
        }
        if (!longest) continue;
        abbreviation = short;
        expansion = longest.key;
        offset = longest.offset;
      } else {
        expansion = nameKey(inside);
        const name = known.get(expansion);
        if (!name) continue;
        abbreviation = initials(name);
        if (!expansions.has(abbreviation) || found.has(abbreviation)) continue;
        const hit = new RegExp(`(?<!${WORD_CHAR})([\\p{L}.]+)[ \\t]*$`, 'u').exec(before);
        if (!hit || abbreviationKey(hit[1]) !== abbreviation) continue;
        offset = hit.index;
      }
      found.set(abbreviation, { abbreviation, expansion, at: { passage: id, offset, text: text.slice(offset, parens.index + parens[0].length) } });
    }
  }
  return found;
}

export function separateAbbreviationAliases(names: ReadonlyMap<string, StoryNamesResult>, matches: ReadonlyMap<string, AbbreviationMatch>) {
  if (matches.size === 0) return names;
  return new Map(
    Array.from(names, ([id, result]) => {
      const primary = new Set(result.entries.map(({ name }) => nameKey(name)));
      const separated: StoryNamesResult['entries'] = [];
      const entries = result.entries.map((entry) => {
        const key = nameKey(entry.name);
        const aliases = entry.aliases.filter((alias) => {
          const other = nameKey(alias);
          if (matches.get(key)?.expansion !== other && matches.get(other)?.expansion !== key) return true;
          if (!primary.has(other)) {
            primary.add(other);
            separated.push({ ...entry, name: alias, aliases: [], at: { [alias]: entry.at[alias] } });
          }
          return false;
        });
        return { ...entry, aliases };
      });
      return [id, { ...result, entries: [...entries, ...separated] }];
    }),
  );
}
