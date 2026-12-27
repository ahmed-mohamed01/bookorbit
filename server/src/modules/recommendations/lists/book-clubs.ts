import { sameWork, workTitleParts } from '../pipeline/work-identity';
import type { ListBook, ParsedList } from './list-book';
import { rawItem } from './list-ranking';
import type { ListDetail, StoredList } from './list-store.repository';

export const GOODREADS_CLUBS = [
  { id: '4170', name: 'Sword & Laser' },
  { id: '1865', name: 'SciFi and Fantasy Book Club' },
  { id: '106876', name: 'Dragons & Jetpacks' },
] as const;

export const REDDIT_CLUB = { id: 'fantasy', name: 'r/Fantasy Book Club' } as const;
export const REDDIT_CLUB_REFRESH_ID = `refresh:club:${REDDIT_CLUB.id}`;
export const CLUB_PAST_LIMIT = 50;
export const CLUB_PAST_ID = 'book_clubs:past';

export function clubMonth(now: Date): string {
  return now.toISOString().slice(0, 7);
}

export function clubList(club: string, period: string, title: string, url: string, books: ListBook[]): ParsedList {
  return {
    listId: `club:${club}:${period}`,
    source: 'book_clubs',
    title,
    lane: null,
    year: null,
    publishedAt: period === 'shelf' ? null : `${period}-01T00:00:00.000Z`,
    url,
    books,
  };
}

export interface ClubCard {
  id: string;
  title: string;
  publishedAt: Date | null;
  items: ListDetail[];
}

export function clubCards(lists: StoredList[], now: Date): ClubCard[] {
  const month = clubMonth(now);
  const current = lists.filter(({ listId }) => listId.endsWith(`:${month}`));
  const past = lists.filter((list) => !current.includes(list));
  return [
    {
      id: `book_clubs:${month}`,
      title: `What book clubs are reading in ${new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' }).format(now)}`,
      publishedAt: new Date(`${month}-01T00:00:00.000Z`),
      items: clubItems(current, false),
    },
    {
      id: CLUB_PAST_ID,
      title: 'Book club picks so far',
      publishedAt: null,
      items: clubItems(past, true),
    },
  ].filter(({ items }) => items.length > 0);
}

function clubItems(lists: StoredList[], past: boolean): ListDetail[] {
  const entries = lists
    .flatMap((list) => list.books.map((book, index) => ({ list, book, index })))
    .sort(
      (a, b) => (b.list.publishedAt ?? '').localeCompare(a.list.publishedAt ?? '') || a.index - b.index || a.list.listId.localeCompare(b.list.listId),
    );
  const picks: { book: ListBook; item: ListDetail; clubs: Set<string> }[] = [];
  const byTitle = new Map<string, typeof picks>();
  const byGoodreadsId = new Map<string, (typeof picks)[number]>();
  for (const { list, book, index } of entries) {
    const { main } = workTitleParts(book.title);
    const variants = byTitle.get(main) ?? [];
    const existing =
      (book.goodreadsBookId ? byGoodreadsId.get(book.goodreadsBookId) : undefined) ??
      variants.find(
        (pick) => (!pick.book.seriesIndex || !book.seriesIndex || pick.book.seriesIndex === book.seriesIndex) && sameWork(pick.book, book),
      );
    const club = book.clubName ?? list.title;
    const item = rawItem(list, book, index);
    if (existing) {
      existing.clubs.add(club);
      if (!existing.item.catalog && item.catalog) existing.item = item;
      if (book.goodreadsBookId) byGoodreadsId.set(book.goodreadsBookId, existing);
    } else if (!past || picks.length < CLUB_PAST_LIMIT) {
      const pick = { book, item, clubs: new Set([club]) };
      picks.push(pick);
      variants.push(pick);
      byTitle.set(main, variants);
      if (book.goodreadsBookId) byGoodreadsId.set(book.goodreadsBookId, pick);
    }
  }
  if (!past) picks.sort((a, b) => b.clubs.size - a.clubs.size);
  return picks.map(({ item, clubs }) => ({
    ...item,
    reason: {
      kind: 'list',
      listTitle: `${new Intl.ListFormat('en').format([...clubs])} ${clubs.size === 1 ? 'pick' : 'picks'}`,
      otherListCount: 0,
    },
  }));
}
