import type { ListBook } from '../lists/list-book';
import { guardianYear } from '../lists/list-link';
import { rawItem } from '../lists/list-ranking';
import type { StoredList } from '../lists/list-store.repository';
import { withOtherLists } from '../lists/other-lists';
import type { WorkRef } from '../pipeline/work-identity';
import { sameWork } from '../pipeline/work-identity';
import type { BrowseHeaderDraft } from './browse-header';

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
export function guardianHeaders(
  lists: StoredList[],
  now: Date,
  otherLists: (work: WorkRef, own: ReadonlySet<string>) => number = () => 0,
): BrowseHeaderDraft[] {
  const ordered = lists.filter(({ source }) => source === 'guardian').sort(newestFirst);
  const years = new Map<number, StoredList[]>();
  for (const list of ordered) {
    const year = guardianYear(list);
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
      items: withOtherLists(itemsOf(group), new Set([`guardian:${year}`]), otherLists, `Guardian: best SFF of ${year}`),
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
      year: guardianYear(latest),
      items: withOtherLists(itemsOf([latest]), new Set([`guardian:${guardianYear(latest)}`]), otherLists),
    },
    ...headers,
  ];
}
