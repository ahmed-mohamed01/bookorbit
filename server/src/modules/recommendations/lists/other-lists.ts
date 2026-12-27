import type { DiscoverSignal } from '@bookorbit/types';
import { authorToken, sameWork, type WorkRef } from '../pipeline/work-identity';
import { guardianYear } from './list-link';
import type { ListBook } from './list-book';
import type { StoredList } from './list-store.repository';

/**
 * The list a reader sees a stored list as. A year's Guardian round-ups show as one list, so a book in three monthly
 * round-ups is on one list, not three. Similar-books answers and shelves are never shown as lists.
 */
export function shownList(list: Pick<StoredList, 'listId' | 'source' | 'publishedAt'>): string | null {
  if (list.source === 'goodreads_similar' || list.source === 'goodreads_shelf') return null;
  if (list.source === 'guardian') return `guardian:${guardianYear(list)}`;
  return list.listId;
}

/** Counts, for a book, the shown lists it is on besides the given ones. */
export function otherListCounter(lists: StoredList[]): (work: WorkRef, own: ReadonlySet<string>) => number {
  const byAuthor = new Map<string, { book: ListBook; shown: string }[]>();
  for (const list of lists) {
    const shown = shownList(list);
    if (!shown) continue;
    for (const book of list.books) {
      for (const token of new Set(book.authors.map(authorToken).filter(Boolean))) {
        byAuthor.set(token, [...(byAuthor.get(token) ?? []), { book, shown }]);
      }
    }
  }
  return (work, own) => {
    const found = new Set<string>();
    for (const token of new Set(work.authors.map(authorToken).filter(Boolean))) {
      for (const { book, shown } of byAuthor.get(token) ?? []) {
        if (!own.has(shown) && sameWork(book, work)) found.add(shown);
      }
    }
    return found.size;
  };
}

type ListReasonItem = WorkRef & { signals?: DiscoverSignal[]; reason: { kind: string; listTitle?: string; otherListCount?: number } };

/**
 * Fills in how many other lists each book of a list row is on. A row merged from several lists is named once by its
 * heading, so its books carry the row's title rather than the list each came from.
 */
export function withOtherLists<T extends ListReasonItem>(
  items: T[],
  own: ReadonlySet<string>,
  count: (work: WorkRef, own: ReadonlySet<string>) => number,
  rowTitle?: string,
): T[] {
  return items.map((item) => {
    if (item.reason.kind !== 'list') return item;
    const otherListCount = count(item, own);
    return {
      ...item,
      reason: { ...item.reason, otherListCount, ...(rowTitle ? { listTitle: rowTitle } : {}) },
      ...(item.signals
        ? {
            signals: item.signals.map((signal) =>
              signal.kind === 'list' ? { ...signal, otherListCount, ...(rowTitle ? { listTitle: rowTitle } : {}) } : signal,
            ),
          }
        : {}),
    };
  });
}
