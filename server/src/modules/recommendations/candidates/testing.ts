import type { AwardCatalogBook, AwardCatalogYear } from '../awards/award-year';
import type { AwardId } from '../awards/award.config';
import type { ListBook } from '../lists/list-book';
import type { StoredList } from '../lists/list-store.repository';
import type { DiscoverTitle } from '../providers/audible-similar.client';

export const AUTHOR = 'A Writer';

export function awardYear(
  awardId: AwardId,
  year: number,
  winners: string[],
  nominees: string[] = [],
  change: Partial<AwardCatalogBook> = {},
): AwardCatalogYear {
  const books = (titles: string[], result: AwardCatalogBook['result']) => titles.map((title) => ({ title, authors: [AUTHOR], result, ...change }));
  return { awardId, year, books: [...books(winners, 'winner'), ...books(nominees, 'nominee')] };
}

export function storedList(source: StoredList['source'], titles: string[], year: number | null = 2026, change: Partial<ListBook> = {}): StoredList {
  return {
    listId: `${source}:${year}`,
    source,
    title: source,
    lane: null,
    year,
    publishedAt: null,
    url: 'https://lists.example/',
    books: titles.map((title) => ({ title, authors: [AUTHOR], seriesName: null, seriesIndex: null, ...change })),
    details: [],
    refreshedAt: new Date('2026-12-01T00:00:00Z'),
  };
}

export function storeTitle(title: string, change: Partial<DiscoverTitle> = {}): DiscoverTitle {
  return {
    asin: 'B000000001',
    title,
    subtitle: null,
    authors: [AUTHOR],
    language: 'english',
    series: [],
    coverUrl: 'https://covers.example/1.jpg',
    year: 2020,
    description: `Blurb of ${title}`,
    adult: false,
    deliveryType: 'SinglePartBook',
    ratingCount: 100,
    rating: 4.5,
    genres: [['Fantasy', 'Epic']],
    ...change,
  };
}
