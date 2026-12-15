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

function compareHeaders(a: BrowseHeaderDraft, b: BrowseHeaderDraft, sort: DiscoverBrowseSort): number {
  const newest = (b.year ?? -Infinity) - (a.year ?? -Infinity);
  const title = a.title.localeCompare(b.title);
  if (sort === 'oldest') return -newest || title;
  if (sort === 'source') {
    const group = sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source);
    const aAward = (a.awardId && awardTitles.get(a.awardId)) || '';
    const bAward = (b.awardId && awardTitles.get(b.awardId)) || '';
    return group || aAward.localeCompare(bAward) || newest || title;
  }
  return newest || title;
}

interface BrowsePageInput {
  pinned: BrowseHeaderDraft[];
  headers: BrowseHeaderDraft[];
  settings: DiscoverBrowseSettings;
  q: string;
  sort: DiscoverBrowseSort;
  page: number;
}

export function allowsHeader({ source, awardId }: BrowseHeaderDraft, settings: DiscoverBrowseSettings): boolean {
  return !settings.sourcesOff.includes(source) && (!awardId || !settings.awardsOff.includes(awardId));
}

export function browsePage(input: BrowsePageInput) {
  const { settings, q, sort } = input;
  const visible = (rows: BrowseHeaderDraft[]) =>
    rows.flatMap((row) => {
      if (!allowsHeader(row, settings)) return [];
      const items = searchItems(row.items, q);
      return items.length ? [{ ...row, items }] : [];
    });
  const headers = visible(input.headers).sort((a, b) => compareHeaders(a, b, sort));
  const headerCount = headers.length;
  const pageCount = Math.ceil(headerCount / settings.pageSize);
  const page = Math.max(1, Math.min(input.page, pageCount));
  return {
    pinned: page === 1 ? visible(input.pinned) : [],
    headers: headers.slice((page - 1) * settings.pageSize, page * settings.pageSize),
    page,
    pageCount,
    headerCount,
  };
}
