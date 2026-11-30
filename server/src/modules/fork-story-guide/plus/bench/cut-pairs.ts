import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { StoryGuideAnchor, StoryGuideLine } from '@bookorbit/types';
import { compareAnchors } from '../../../story-guides/fixes/apply-fixes';
import { nameKey } from '../../../story-guides/pipeline/name-text';
import type { PlusStoryGuidePayload } from '../passage-count';

import { renderCardDescription } from './card-description';

type Cut = { s: number; o: number };
type Entity = PlusStoryGuidePayload['entities'][number];
type BlindPair = {
  id: string;
  book: string;
  name: string;
  kind: Entity['kind'];
  X: { description: string };
  Y: { description: string };
};
type Arm = 'a' | 'b';
type DescriptionMode = 'legacy' | 'card';

function atCut(anchor: StoryGuideAnchor, cut: Cut, throughQuote = false): boolean {
  return anchor.s < cut.s || (anchor.s === cut.s && 'o' in anchor && anchor.o + (throughQuote ? anchor.q.length : 0) <= cut.o);
}

function lastAt(lines: readonly StoryGuideLine[] | undefined, cut: Cut): string | undefined {
  return lines?.findLast(({ through }) => atCut(through, cut))?.text;
}

function description(payload: PlusStoryGuidePayload, entity: Entity, cut: Cut, mode: DescriptionMode): string {
  if (mode === 'card') {
    const visible = (at: StoryGuideAnchor) => atCut(at, cut, true);
    const text =
      entity.card ||
      entity.guise ||
      payload.ties.some(({ a, b }) => a === entity.key || b === entity.key) ||
      payload.entities.some((entry) => entry.guise?.of.some(({ key }) => key === entity.key))
        ? renderCardDescription(
            entity,
            entity.card,
            payload.events ?? [],
            visible,
            payload.strands,
            payload.entities,
            payload.ties,
            (s) => payload.sections.find((section) => section.s === s)?.title || `Chapter ${s + 1}`,
          )
        : undefined;
    return (
      text ||
      (entity.card ? undefined : entity.profiles?.findLast(({ through }) => visible(through))?.text) ||
      entity.lines.findLast(({ through }) => visible(through))?.text ||
      ''
    );
  }
  return lastAt(entity.profiles, cut) ?? lastAt(entity.lines, cut) ?? '';
}

function visible(payload: PlusStoryGuidePayload, cut: Cut) {
  return payload.entities
    .flatMap((entity) => {
      if (!entity.names.some(({ at }) => atCut(at, cut))) return [];
      const names = [...entity.names, ...entity.joins.filter(({ at }) => atCut(at, cut)).flatMap(({ names }) => names)]
        .filter(({ at }) => atCut(at, cut))
        .sort((a, b) => compareAnchors(a.at, b.at))
        .map(({ text }) => text);
      const keys = [...new Set(names.map(nameKey))];
      const name = names.includes(entity.name) ? entity.name : names[0];
      return [{ entity, keys, name, canonical: nameKey(name) }];
    })
    .sort(
      (a, b) =>
        (b.entity.passageCount ?? b.entity.names.length) - (a.entity.passageCount ?? a.entity.names.length) ||
        a.canonical.localeCompare(b.canonical, 'en'),
    );
}

export function buildCutPairs(
  a: PlusStoryGuidePayload,
  b: PlusStoryGuidePayload,
  cut: Cut,
  top: number,
  seed: string,
  book: string,
  modes: readonly [DescriptionMode, DescriptionMode] = ['legacy', 'legacy'],
): { pairs: BlindPair[]; key: Record<string, { X: Arm; Y: Arm }>; visibleA: number; visibleB: number } {
  const left = visible(a, cut);
  const right = visible(b, cut);
  const byName = new Map<string, (typeof right)[number][]>();
  const byAlias = new Map<string, (typeof right)[number][]>();
  for (const entry of right) {
    for (const [index, keys] of [
      [byName, [entry.canonical]],
      [byAlias, entry.keys],
    ] as const) {
      for (const key of keys) {
        const group = index.get(key) ?? [];
        group.push(entry);
        index.set(key, group);
      }
    }
  }

  const pairs: BlindPair[] = [];
  const key: Record<string, { X: Arm; Y: Arm }> = {};
  const used = new Set<Entity>();
  for (const entry of left) {
    if (pairs.length >= top) break;
    const exact = byName.get(entry.canonical)?.find(({ entity }) => !used.has(entity));
    const shared = exact ?? entry.keys.flatMap((name) => byAlias.get(name) ?? []).find(({ entity }) => !used.has(entity));
    if (!shared) continue;
    const lhs = { description: description(a, entry.entity, cut, modes[0]) };
    const rhs = { description: description(b, shared.entity, cut, modes[1]) };
    if (!lhs.description.trim() && !rhs.description.trim()) continue;
    const id = `${book}:${entry.name}`;
    if (Object.hasOwn(key, id)) continue;
    used.add(shared.entity);
    const flip =
      (createHash('sha256')
        .update(JSON.stringify([seed, id]))
        .digest()[0] &
        1) !==
      0;
    pairs.push({ id, book, name: entry.name, kind: entry.entity.kind, X: flip ? rhs : lhs, Y: flip ? lhs : rhs });
    key[id] = flip ? { X: 'b', Y: 'a' } : { X: 'a', Y: 'b' };
  }
  return { pairs, key, visibleA: left.length, visibleB: right.length };
}

function readPayload(path: string): PlusStoryGuidePayload {
  const value = JSON.parse(readFileSync(path, 'utf8')) as PlusStoryGuidePayload;
  if (value?.format !== 1 || !Array.isArray(value.entities)) throw new TypeError('Expected a format 1 story guide payload');
  return value;
}

function isMode(value: string): value is DescriptionMode {
  return value === 'legacy' || value === 'card';
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  const [aPath, bPath, anchor, top, seed, book, prefix, left = 'legacy', right = 'legacy'] = process.argv.slice(2);
  if (!prefix || !book.trim() || process.argv.length > 11 || !isMode(left) || !isMode(right))
    throw new TypeError(`Usage: cut-pairs.ts A.json B.json '{"s":0,"o":0}' TOP SEED BOOK OUTPUT_PREFIX [legacy|card] [legacy|card]`);
  const cut = JSON.parse(anchor) as Cut;
  const limit = Number(top);
  if (![cut?.s, cut?.o, limit].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new TypeError('Cut section, cut offset and top-n must be non-negative integers');
  }
  const a = readPayload(aPath);
  const b = readPayload(bPath);
  const result = buildCutPairs(a, b, cut, limit, seed, book, [left, right]);
  writeFileSync(`${prefix}_pairs.json`, JSON.stringify(result.pairs, null, 2) + '\n');
  writeFileSync(`${prefix}_key.json`, JSON.stringify(result.key, null, 2) + '\n');
  console.log(`a=${result.visibleA} b=${result.visibleB} pairs=${result.pairs.length}`);
}
