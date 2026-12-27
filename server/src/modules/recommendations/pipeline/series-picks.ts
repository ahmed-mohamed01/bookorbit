import { compareSeriesIndices, parseSeriesIndex, type SeriesIndex } from '@bookorbit/types';

import { MAX_PICKS_PER_SECTION } from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { primarySeries } from './pick-filter';
import { toBuiltItem, type BuiltItem, type SeedList } from './pick-scoring';
import type { ReadingRow } from './seed-selection';
import { authorToken, seriesToken, shownTitle } from './work-identity';

interface SeriesProgress {
  index: SeriesIndex;
  finishedAt: number;
  seed: ReadingRow;
  aliases: Set<string>;
}

function volumeIndex(value: string | null): SeriesIndex | null {
  return parseSeriesIndex(value)?.replace(/(^|\.)0+(?=\d)/g, '$1') ?? null;
}

export function seriesCandidates(
  rows: ReadingRow[],
  seeds: SeedList[],
  candidates: DiscoverTitle[],
): {
  item: BuiltItem;
  progress: SeriesProgress;
  index: SeriesIndex;
}[] {
  const byName = new Map<string, SeriesProgress>();
  const byAsin = new Map<string, SeriesProgress>();
  const keys = (name: string, authors: string[]) => {
    const series = seriesToken(name);
    return !series
      ? []
      : authors
          .map(authorToken)
          .filter(Boolean)
          .map((author) => JSON.stringify([series, author]));
  };
  for (const row of rows) {
    if (row.status !== 'read' && row.status !== 'rereading') continue;
    const index = volumeIndex(row.seriesIndex);
    if (index === null || !row.seriesName) continue;
    const aliases = keys(row.seriesName, row.authors);
    const matches = aliases.flatMap((alias) => byName.get(alias) ?? []);
    const finishedAt = row.finishedAt?.getTime() ?? 0;
    const progress: SeriesProgress = { index, finishedAt, seed: row, aliases: new Set(aliases) };
    for (const match of matches) {
      if (compareSeriesIndices(match.index, progress.index) > 0) progress.index = match.index;
      if (match.finishedAt > progress.finishedAt) {
        progress.finishedAt = match.finishedAt;
        progress.seed = match.seed;
      }
      for (const alias of match.aliases) progress.aliases.add(alias);
    }
    for (const alias of progress.aliases) byName.set(alias, progress);
  }
  const blocked = new Set<SeriesProgress>();
  const dislikes = rows.filter(({ status, rating }) => status === 'abandoned' || (rating !== null && rating <= 2));
  const untagged = new Map<string, Set<SeriesIndex | null>>();
  for (const row of dislikes) {
    if (row.seriesName) continue;
    const indices = untagged.get(row.groupKey) ?? new Set<SeriesIndex | null>();
    indices.add(volumeIndex(row.seriesIndex));
    untagged.set(row.groupKey, indices);
  }
  for (const row of rows) {
    if (!row.seriesName) continue;
    const indices = untagged.get(row.groupKey);
    const disliked = row.status === 'abandoned' || (row.rating !== null && row.rating <= 2);
    if (!disliked && !indices) continue;
    for (const alias of keys(row.seriesName, row.authors)) {
      const progress = byName.get(alias);
      if (!progress) continue;
      const atOrAbove = (index: SeriesIndex | null) => index === null || compareSeriesIndices(index, progress.index) >= 0;
      if ((disliked && atOrAbove(volumeIndex(row.seriesIndex))) || (indices && [...indices].some(atOrAbove))) blocked.add(progress);
    }
  }
  for (const { seed, match } of seeds) {
    const asin = primarySeries(match)?.asin;
    const progress =
      seed.seriesName &&
      keys(seed.seriesName, seed.authors)
        .map((alias) => byName.get(alias))
        .find(Boolean);
    if (asin && progress) byAsin.set(asin, progress);
  }

  return candidates.flatMap((title) => {
    const series = primarySeries(title);
    if (!series) return [];
    const index = volumeIndex(series.index);
    const progress =
      (series.asin && byAsin.get(series.asin)) ||
      keys(series.name, title.authors)
        .map((alias) => byName.get(alias))
        .find(Boolean);
    if (!progress || blocked.has(progress) || index === null || compareSeriesIndices(index, progress.index) <= 0) return [];
    const { title: seedTitle, authors, audibleId } = progress.seed;
    const reason = { kind: 'seeds' as const, seedTitle: shownTitle(seedTitle), otherSeedCount: 0 };
    return [{ item: { ...toBuiltItem(title, reason), seed: { title: seedTitle, authors, audibleId } }, progress, index }];
  });
}

export function nextSeriesItems(candidates: ReturnType<typeof seriesCandidates>, owned: BuiltItem[]): BuiltItem[] {
  const ownedKeys = new Set(owned.map(({ workKey }) => workKey));
  const seen = new Set<SeriesProgress>();
  return candidates
    .sort(
      (a, b) =>
        b.progress.finishedAt - a.progress.finishedAt || compareSeriesIndices(a.index, b.index) || a.item.workKey.localeCompare(b.item.workKey),
    )
    .flatMap(({ item, progress, index }) => {
      if (seen.has(progress)) return [];
      seen.add(progress);
      if (ownedKeys.has(item.workKey) || BigInt(index.split('.')[0]) > BigInt(progress.index.split('.')[0]) + 1n) return [];
      return [item];
    })
    .slice(0, MAX_PICKS_PER_SECTION);
}

export function withoutSeriesPicks<T extends { kind: string; items: { workKey: string }[] }>(row: T, keys: ReadonlySet<string>): T {
  return row.kind === 'series' || !keys.size ? row : { ...row, items: row.items.filter(({ workKey }) => !keys.has(workKey)) };
}
