import { BadRequestException } from '@nestjs/common';

import { csvRows, SERIES_CSV_LIMITS, TIER_LISTS_CSV_LIMITS } from './tier-csv';

export const TIER_LETTERS = ['', 'S', 'A', 'B', 'C', 'D', 'E', 'F', 'DNF'] as const;
export const TIER_VALUES = [0, 1, 0.8, 0.6, 0.4, 0.2, 0.1, 0, 0.1] as const;
export type TierLetter = Exclude<(typeof TIER_LETTERS)[number], ''>;
const RATING_CODE = new Map(TIER_LETTERS.slice(1).map((letter, i) => [letter, i + 1]));
const IGNORED = new Set(['', 'TO_READ', 'READING', 'RECOMMENDATIONS', 'SKIP']);

export interface TierSeries {
  id: string;
  title: string;
  author: string;
  slug: string;
}

export interface TierData {
  series: TierSeries[];
  lists: Uint8Array[];
  ratings: number;
}

export function ratingCode(letter: TierLetter): number {
  return RATING_CODE.get(letter)!;
}

function metadata(value: string): string {
  if (/\p{Cc}/u.test(value.replace(/[\t\r\n]/gu, ''))) {
    throw new BadRequestException('Tier CSV metadata has invalid characters');
  }
  return value.replace(/\s+/gu, ' ').trim();
}

function readCatalog(bytes: Buffer, referencedIds: ReadonlySet<string>): Map<string, string> {
  const rows = csvRows(bytes, SERIES_CSV_LIMITS);
  if (rows.next().value?.join(',') !== 'id,title,slug,tier_lists') throw new BadRequestException('Invalid tier series CSV header');
  const catalog = new Map<string, string>();
  const seenIds = new Set<string>();
  for (const [id, title, slug, count, ...extra] of rows) {
    if (!/^[a-z0-9_-]+$/i.test(id) || !title || slug === undefined || !/^\d+$/.test(count) || extra.length || seenIds.has(id)) {
      throw new BadRequestException('Invalid tier series CSV row');
    }
    seenIds.add(id);
    metadata(title);
    const normalizedSlug = metadata(slug);
    if (referencedIds.has(id)) catalog.set(id, normalizedSlug);
  }
  return catalog;
}

export function parseTierData(tierlists: Buffer, seriesCsv: Buffer): TierData {
  const rows = csvRows(tierlists, TIER_LISTS_CSV_LIMITS);
  const header = rows.next().value;
  if (!header || header[0] !== 'title' || header.length < 2) throw new BadRequestException('Invalid tier lists CSV header');
  const expected = new Set(['slug', 'author', '#']);
  const fields = new Map<string, string[]>();
  for (let i = 0; i < expected.size; i++) {
    const row = rows.next().value;
    if (!row || row.length !== header.length || !expected.has(row[0]) || fields.has(row[0])) {
      throw new BadRequestException('Tier lists CSV requires slug, author and # metadata rows');
    }
    fields.set(row[0], row);
  }
  const columnIds = fields
    .get('#')!
    .slice(1)
    .map((id) => id.trim());
  const catalog = readCatalog(seriesCsv, new Set(columnIds));
  const ids = new Set<string>();
  const series = header.slice(1).map((title, i) => {
    const id = columnIds[i];
    if (!catalog.has(id) || ids.has(id) || !metadata(title)) throw new BadRequestException('Invalid tier lists series metadata');
    ids.add(id);
    return {
      id,
      title: metadata(title),
      author: metadata(fields.get('author')![i + 1]),
      slug: metadata(fields.get('slug')![i + 1]) || catalog.get(id)!,
    };
  });

  const seen = new Set<string>();
  const lists: Uint8Array[] = [];
  let ratings = 0;
  for (const row of rows) {
    if (!/^\d+$/.test(row[0]) || row.length > header.length) throw new BadRequestException('Invalid tier list row');
    const list = Buffer.alloc(series.length);
    let count = 0;
    for (let i = 1; i < row.length; i++) {
      const letter = row[i].trim();
      if (IGNORED.has(letter)) continue;
      const code = RATING_CODE.get(letter as TierLetter);
      if (!code) throw new BadRequestException('Invalid tier rating');
      list[i - 1] = code;
      count++;
    }
    if (count < 5) continue;
    const key = list.toString('base64');
    if (seen.has(key)) continue;
    seen.add(key);
    lists.push(list);
    ratings += count;
  }
  if (!lists.length) throw new BadRequestException('Tier lists CSV has no lists with at least five ratings');
  return { series, lists, ratings };
}
