import type { DiscoverBrowseGroup, DiscoverBrowseSettings, DiscoverBrowseSort, DiscoverBrowseSource } from '@bookorbit/types';

import { AWARDS, type AwardId } from '../awards/award.config';
import type { BrowseHeaderDraft } from './browse-header';

const sourceOrder: DiscoverBrowseSource[] = ['npr', 'goodreads', 'guardian', 'hardcover', 'awards'];
const awardTitles = new Map(AWARDS.map(({ id, title }) => [id, title]));
// The newest award of a year first, as the award rows are.
const awardOrder = new Map([...AWARDS].sort((a, b) => b.month - a.month).map(({ id }, index) => [id, index]));
const yearOrder: BrowseHeaderDraft['source'][] = ['npr', 'awards', 'guardian', 'goodreads', 'hardcover'];

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function searchItems(items: BrowseHeaderDraft['items'], q: string): BrowseHeaderDraft['items'] {
  const query = fold(q.trim());
  if (!query) return items;
  return items.filter(({ title, authors }) => fold(title).includes(query) || authors.some((author) => fold(author).includes(query)));
}

export function searchHeader(row: BrowseHeaderDraft, q: string): BrowseHeaderDraft['items'] {
  const query = fold(q.trim());
  return fold(row.title).includes(query) ||
    fold(row.source).includes(query) ||
    fold(row.awardId ? (awardTitles.get(row.awardId) ?? '') : '').includes(query)
    ? row.items
    : searchItems(row.items, q);
}

function sourceRank(source: BrowseHeaderDraft['source']): number {
  return source === 'web' ? sourceOrder.length : sourceOrder.indexOf(source);
}

function compareHeaders(a: BrowseHeaderDraft, b: BrowseHeaderDraft, sort: DiscoverBrowseSort): number {
  const newest = (b.year ?? -Infinity) - (a.year ?? -Infinity);
  const title = a.title.localeCompare(b.title);
  if (sort === 'oldest') return -newest || title;
  if (sort === 'source') {
    const group = sourceRank(a.source) - sourceRank(b.source);
    const aAward = (a.awardId && awardTitles.get(a.awardId)) || '';
    const bAward = (b.awardId && awardTitles.get(b.awardId)) || '';
    return group || aAward.localeCompare(bAward) || newest || title;
  }
  return newest || title;
}

export function inGroup({ source, awardId }: Pick<BrowseHeaderDraft, 'source' | 'awardId'>, group?: DiscoverBrowseGroup, award?: AwardId): boolean {
  if (!group) return true;
  if (source === 'awards') return group === 'awards' && (!award || awardId === award);
  return group === (source === 'goodreads' || source === 'hardcover' ? 'readers' : 'critics');
}

/** Takes the sources of one year in turn, so no source fills the year before another is seen. Undated lists are current, so they lead. */
export function yearByYear(headers: BrowseHeaderDraft[], sort: DiscoverBrowseSort): BrowseHeaderDraft[] {
  const years = new Map<number | null, BrowseHeaderDraft[]>();
  for (const header of headers) years.set(header.year, [...(years.get(header.year) ?? []), header]);
  return [...years]
    .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : sort === 'oldest' ? a - b : b - a))
    .flatMap(([, rows]) => {
      const queues = yearOrder.map((source) =>
        rows
          .filter((row) => row.source === source)
          .sort((a, b) => (awardOrder.get(a.awardId!) ?? 0) - (awardOrder.get(b.awardId!) ?? 0) || a.title.localeCompare(b.title)),
      );
      return Array.from({ length: Math.max(...queues.map(({ length }) => length)) }, (_, turn) =>
        queues.flatMap((queue) => queue[turn] ?? []),
      ).flat();
    });
}

interface BrowsePageInput {
  pinned: BrowseHeaderDraft[];
  everyone?: BrowseHeaderDraft;
  headers: BrowseHeaderDraft[];
  settings: DiscoverBrowseSettings;
  q: string;
  sort: DiscoverBrowseSort;
  page: number;
  byYear?: boolean;
}

export function allowsHeader({ source, awardId }: Pick<BrowseHeaderDraft, 'source' | 'awardId'>, settings: DiscoverBrowseSettings): boolean {
  return (source === 'web' || !settings.sourcesOff.includes(source)) && (!awardId || !settings.awardsOff.includes(awardId));
}

export function browsePage(input: BrowsePageInput) {
  const { settings, q, sort } = input;
  const visible = (rows: BrowseHeaderDraft[]) =>
    rows.flatMap((row) => {
      if (!allowsHeader(row, settings)) return [];
      const items = searchHeader(row, q);
      return items.length ? [{ ...row, items }] : [];
    });
  const shown = visible(input.headers);
  const headers = input.byYear ? yearByYear(shown, sort) : shown.sort((a, b) => compareHeaders(a, b, sort));
  const headerCount = headers.length;
  const pageCount = Math.ceil(headerCount / settings.pageSize);
  const page = Math.max(1, Math.min(input.page, pageCount));
  const [everyone] = page === 1 && input.everyone ? visible([input.everyone]) : [];
  return {
    pinned: page === 1 ? visible(input.pinned) : [],
    ...(everyone ? { everyone } : {}),
    headers: headers.slice((page - 1) * settings.pageSize, page * settings.pageSize),
    page,
    pageCount,
    headerCount,
  };
}
