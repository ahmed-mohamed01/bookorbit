import { sameWork } from '../pipeline/work-identity';
import type { AwardBook } from './award-parser';
import type { AwardItem, AwardStoreRepository } from './award-store.repository';
import { yearItems, type AwardCatalogYear } from './award-year';
import type { AwardId } from './award.config';

export async function reusableAwardItems(store: AwardStoreRepository, id: AwardId, books: AwardBook[]): Promise<AwardItem[]> {
  if (!books.length) return [];

  const wanted = (year: AwardCatalogYear) => year.awardId !== id && year.books.some((book) => books.some((target) => sameWork(target, book)));
  const [latest, history] = await Promise.all([store.latestCatalog(), store.historyCatalog()]);
  const historicalYears = new Map<AwardId, number[]>();
  for (const { awardId, year } of history.filter(wanted)) {
    const years = historicalYears.get(awardId) ?? [];
    years.push(year);
    historicalYears.set(awardId, years);
  }

  const results = await Promise.all([
    ...latest.filter(wanted).map(async ({ awardId }) => (await store.find(awardId))?.items ?? []),
    ...[...historicalYears].map(async ([awardId, years]) => (await store.history(awardId, years)).flatMap(yearItems)),
  ]);
  return results
    .flat()
    .filter(({ matched }) => matched)
    .sort((a, b) => Number(!!a.failed) - Number(!!b.failed));
}
