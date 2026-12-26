import type { ListBook } from '../lists/list-book';
import { rawItem } from '../lists/list-ranking';
import type { StoredList } from '../lists/list-store.repository';
import { sameWork } from '../pipeline/work-identity';
import type { BrowseHeaderDraft } from './browse-header';

function yearOf(list: StoredList): number {
  return new Date(list.publishedAt ?? 0).getUTCFullYear();
}

function newestFirst(a: StoredList, b: StoredList): number {
  return (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.listId.localeCompare(b.listId);
}

function itemsOf(lists: StoredList[]): BrowseHeaderDraft['items'] {
  const kept: ListBook[] = [];
  return lists.flatMap((list) =>
    list.books.flatMap((book, index) => {
      if (kept.some((other) => sameWork(other, book))) return [];
      kept.push(book);
      return [rawItem(list, book, index)];
    }),
  );
}

/**
 * One header per year of Guardian round-ups, newest year first, and for the current year one more
 * for its newest round-up alone, placed first under that round-up's own title.
 */
export function guardianHeaders(lists: StoredList[], now: Date): BrowseHeaderDraft[] {
  const ordered = lists.filter(({ source }) => source === 'guardian').sort(newestFirst);
  const years = new Map<number, StoredList[]>();
  for (const list of ordered) {
    const year = yearOf(list);
    const group = years.get(year);
    if (group) group.push(list);
    else years.set(year, [list]);
  }
  const headers = [...years]
    .sort(([a], [b]) => b - a)
    .map(([year, group]): BrowseHeaderDraft => ({
      id: `guardian:${year}`,
      kind: 'list',
      source: 'guardian',
      title: `Guardian: best SFF of ${year}`,
      sourceUrl: group[0].url,
      year,
      items: itemsOf(group),
    }));

  const latest = years.get(now.getUTCFullYear())?.[0];
  if (!latest) return headers;
  return [
    {
      id: 'guardian:latest',
      kind: 'list',
      source: 'guardian',
      title: latest.title,
      sourceUrl: latest.url,
      year: yearOf(latest),
      items: itemsOf([latest]),
    },
    ...headers,
  ];
}
