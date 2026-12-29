import type { DiscoverBrowseSettings, DiscoverBrowseSort, DiscoverBrowseSource } from '@bookorbit/types';

import { AWARDS } from '../awards/award.config';
import type { BrowseHeaderDraft } from './browse-header';

const sourceOrder: DiscoverBrowseSource[] = ['npr', 'goodreads', 'guardian', 'hardcover', 'awards'];
const awardTitles = new Map(AWARDS.map(({ id, title }) => [id, title]));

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

interface BrowsePageInput {
  pinned: BrowseHeaderDraft[];
  everyone?: BrowseHeaderDraft;
  headers: BrowseHeaderDraft[];
  settings: DiscoverBrowseSettings;
  q: string;
  sort: DiscoverBrowseSort;
  page: number;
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
  const headers = visible(input.headers).sort((a, b) => compareHeaders(a, b, sort));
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
