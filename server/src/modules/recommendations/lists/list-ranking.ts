import { unmatchedItem } from '../awards/award-matcher.service';
import { CURATED_LIST_WEIGHTS } from '../discover.constants';
import type { DismissedWork } from '../pipeline/dismissed-work';
import { isStandIn, knownYear } from '../pipeline/listed-year';
import type { BuiltItem, BuiltSection, Candidate, ListMention } from '../pipeline/pick-scoring';
import { authorToken, sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { ListBook } from './list-book';
import type { ListDetail, StoredList } from './list-store.repository';
import { linkedListSignal, listYear } from './list-link';
import { otherListCounter, shownList, withOtherLists } from './other-lists';

export function rawItem(list: StoredList, book: ListBook, index: number): ListDetail {
  const reason = { kind: 'list' as const, listTitle: list.title, otherListCount: 0 };
  const detail = list.details[index];
  const year = listYear(list);
  const signal = linkedListSignal(list.listId, list.title, year, book.result ?? null, 0);
  const signals = signal.link ? [signal] : undefined;
  if (!detail) return { ...unmatchedItem(book, reason), ...(signals ? { signals } : {}) };
  const shown: ListDetail = { ...detail, year: knownYear(detail.year), reason, ...(signals ? { signals } : {}) };
  delete shown.retryAt;
  // Saved before stand-ins were recognized. Without it, the list's own details show the book.
  if (shown.catalog && isStandIn(shown.catalog)) delete shown.catalog;
  else if (shown.catalog) shown.catalog = { ...shown.catalog, year: knownYear(shown.catalog.year) };
  return shown;
}

export function listTitle(item: ListDetail): DiscoverTitle {
  if (item.catalog) return item.catalog;
  const { workKey, audibleId, seriesName, seriesIndex } = item;
  return {
    ...item,
    asin: audibleId ?? workKey,
    series: seriesName ? [{ asin: null, name: seriesName, index: seriesIndex }] : [],
    genres: [],
    rating: null,
    ratingCount: 0,
    adult: false,
    deliveryType: null,
  };
}

export function listDismissed(item: BuiltItem, hidden: (work: DismissedWork) => boolean, seriesName?: string): boolean {
  return hidden(item) || hidden({ ...item, seriesName });
}

export function indexLists(lists: StoredList[]) {
  const indexed = new Map<string, { book: ListBook; mention: ListMention }[]>();
  const byWork = new Map<string, Candidate>();
  for (const list of lists) {
    if (list.source === 'goodreads_similar') continue;
    for (const [index, book] of list.books.entries()) {
      const weight =
        list.source === 'goodreads_shelf'
          ? CURATED_LIST_WEIGHTS.shelf * (1 - index / 100)
          : list.source === 'goodreads_choice'
            ? CURATED_LIST_WEIGHTS[book.result ?? 'nominee']
            : list.source === 'guardian'
              ? CURATED_LIST_WEIGHTS.guardian
              : list.source === 'hardcover'
                ? CURATED_LIST_WEIGHTS.hardcover
                : CURATED_LIST_WEIGHTS.npr;
      const mention = { list: list.listId, title: list.title, weight, lane: list.lane, year: listYear(list), result: book.result ?? null };
      for (const token of new Set(book.authors.map(authorToken).filter(Boolean))) {
        const entries = indexed.get(token) ?? [];
        entries.push({ book, mention });
        indexed.set(token, entries);
      }

      if (list.source === 'goodreads_shelf') continue;
      const item = rawItem(list, book, index);
      const previous = byWork.get(workKey(book));
      if (!previous || (!previous.item?.audibleId && item.audibleId)) {
        byWork.set(workKey(book), { title: listTitle(item), votes: [], against: [], item });
      }
    }
  }
  return {
    candidates: [...byWork.values()],
    mentions: (work: WorkRef): ListMention[] =>
      [...new Set(work.authors.flatMap((author) => indexed.get(authorToken(author)) ?? []))]
        .filter(({ book }) => sameWork(book, work))
        .map(({ mention }) => mention),
  };
}

const ROWS = [
  { id: 'npr-sff', filter: /^npr:\d+:sff$/, title: (year: number | null) => `NPR Books We Love ${year}: Sci-fi & fantasy` },
  { id: 'npr-nonfiction', filter: /^npr:\d+:nonfiction$/, title: (year: number | null) => `NPR Books We Love ${year}: Nonfiction` },
  {
    id: 'choice-sff',
    filter: /^goodreads-choice:\d+:(?:fantasy|science_fiction)$/,
    title: (year: number | null) => `Goodreads Choice ${year}: Fantasy & sci-fi`,
  },
  {
    id: 'choice-nonfiction',
    filter: /^goodreads-choice:\d+:(?:nonfiction|history)$/,
    title: (year: number | null) => `Goodreads Choice ${year}: Nonfiction & history`,
  },
  { id: 'hardcover-trending', filter: /^hardcover:trending$/, title: () => 'Hardcover: trending this month' },
  {
    id: 'guardian',
    filter: /^guardian:/,
    title: (_year: number | null, publishedAt: string | null) =>
      `Guardian: best recent SFF, ${new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(new Date(publishedAt ?? 0))}`,
  },
];

export function listRows(lists: StoredList[], itemFor: (list: StoredList, book: ListBook, index: number) => BuiltItem | undefined): BuiltSection[] {
  const otherLists = otherListCounter(lists);
  return ROWS.flatMap(({ id, filter, title }) => {
    const ordered = lists
      .filter(({ listId }) => filter.test(listId))
      .sort(
        (a, b) =>
          (id === 'guardian' ? 0 : (b.year ?? 0) - (a.year ?? 0)) ||
          (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') ||
          a.listId.localeCompare(b.listId),
      );
    const [latest] = ordered;
    if (!latest || latest.source === 'goodreads_similar' || latest.source === 'web') return [];
    const included = id === 'guardian' ? [latest] : ordered.filter(({ year }) => year === latest.year);
    const seen = new Set<string>();
    const items = included.flatMap((list) =>
      list.books.flatMap((book, index) => {
        const item = itemFor(list, book, index);
        if (!item || seen.has(item.workKey)) return [];
        seen.add(item.workKey);
        return [item];
      }),
    );
    const rowTitle = title(latest.year, latest.publishedAt);
    const own = new Set(included.flatMap((list) => shownList(list) ?? []));
    return [
      {
        section: {
          id: `list:${id}`,
          kind: 'list' as const,
          title: rowTitle,
          sourceUrl: latest.url,
          sources: [latest.source],
          items: withOtherLists(items, own, otherLists, included.length > 1 ? rowTitle : undefined),
        },
        at: Math.max(...included.map(({ refreshedAt }) => refreshedAt.getTime())),
      },
    ];
  })
    .sort((a, b) => b.at - a.at)
    .map(({ section }) => section);
}
