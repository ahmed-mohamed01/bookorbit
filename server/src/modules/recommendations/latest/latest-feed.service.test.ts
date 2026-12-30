/* eslint-disable @typescript-eslint/require-await */
import type { DiscoverItem, DiscoverSection } from '@bookorbit/types';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { DismissedWork } from '../pipeline/dismissed-work';
import type { RequestUser } from '../../../common/types/request-user';
import type { BrowseHeaderDraft } from '../browse/browse-header';
import type { SavedListSnapshot } from '../schema/discover.schema';
import type { StoredList } from '../lists/list-store.repository';
import { workKey } from '../pipeline/work-identity';
import { ReaderStateService } from '../reader-state/reader-state.service';
import type { LatestSeen, LatestStoredCard } from './latest-cards';
import { latestDraft, LatestFeedService } from './latest-feed.service';
import type { LatestState } from './latest-state.repository';
import { tasteFit } from './taste-fit';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-26T12:00:00Z');
const reader = { id: 7 } as RequestUser;
const other = { id: 8 } as RequestUser;

function item(key: string): BrowseHeaderDraft['items'][number] {
  return {
    workKey: key,
    title: `Book ${key}`,
    subtitle: null,
    authors: ['Author'],
    seriesName: null,
    seriesIndex: null,
    coverUrl: null,
    year: 2026,
    description: null,
    audibleId: null,
    isbn13: null,
    language: 'en',
    reason: { kind: 'list', listTitle: '', otherListCount: 0 },
  };
}

function list(
  listId: string,
  source: StoredList['source'],
  publishedAt: string | null,
  year: number | null,
  keys: string[],
): { list: StoredList; row: BrowseHeaderDraft } {
  return {
    list: {
      listId,
      source,
      title: `The Guardian: ${listId}`,
      lane: null,
      year,
      publishedAt,
      url: `https://example.org/${listId}`,
      books: [],
      details: [],
      refreshedAt: now,
    },
    row: {
      id: listId,
      kind: 'list',
      source: source === 'goodreads_choice' ? 'goodreads' : (source as 'npr'),
      title: listId,
      year,
      items: keys.map(item),
    },
  };
}

const fitScores = (keys: string[], by: Record<string, string> = {}) => ({ scores: Object.fromEntries(keys.map((key) => [`w:${key}`, 70])), by });

function setup() {
  const guardian = list('guardian:a', 'guardian', new Date(now.getTime() - 2 * DAY).toISOString(), null, ['g1', 'g2', 'g3']);
  const npr = list('npr:2026:sff', 'npr', null, 2026, ['n1', 'n2', 'n3', 'n4']);
  const rows = {
    build: {
      generatedAt: '2026-12-25T00:00:00.000Z',
      personal: 'ready' as const,
      hideGoodreads: false,
      dismissal: vi.fn<(work: DismissedWork) => boolean>(() => false),
      events: [] as { kind: string; title: string; authors: string[]; rating?: number }[],
      fit: fitScores(['g1', 'g2', 'n1', 'n2', 'n3'], { 'w:n1': 'Anathem' }),
    },
    settings: {},
    libraryId: null,
    mentions: () => [],
    lists: [guardian.list, npr.list],
    entries: new Map([
      ['guardian:a', ['g1', 'g2', 'g3']],
      ['npr:2026:sff', ['n1', 'n2', 'n3', 'n4']],
    ]),
    rows: [guardian.row, npr.row],
  };
  const states = new Map<number, LatestState>();
  const opens = new Map<number, Map<string, Date>>();
  const seenRows = new Map<string, LatestSeen>();
  const store = {
    state: vi.fn(async (userId: number) => states.get(userId)),
    saveState: vi.fn(async (userId: number, rankedAt: Date, fingerprint: string, cards: LatestStoredCard[], madeSeen: Record<string, string>) => {
      states.set(userId, { userId, rankedAt, fingerprint, cards, madeSeen });
    }),
    opens: vi.fn(async (userId: number) => new Map(opens.get(userId) ?? [])),
    markOpened: vi.fn(async (userId: number, cardId: string, at: Date) => {
      opens.set(userId, new Map(opens.get(userId) ?? []).set(cardId, at));
    }),
    see: vi.fn(async (cards: { id: string; entries: string[] }[], at: Date) => {
      const baseline = !seenRows.size;
      return new Map(
        cards.map(({ id, entries }) => {
          const row = seenRows.get(id) ?? { firstSeenAt: at, baseline, entries: {} };
          const merged = { ...Object.fromEntries(entries.map((key) => [key, at.toISOString()])), ...row.entries };
          seenRows.set(id, { ...row, entries: merged });
          return [id, seenRows.get(id)!];
        }),
      );
    }),
  };
  const annotateBrowse = vi.fn(async (drafts: BrowseHeaderDraft[]): Promise<DiscoverSection[]> =>
    drafts.map(({ id, kind, title, items }) => ({
      id,
      kind: kind as DiscoverSection['kind'],
      title,
      items: items.map(
        (built) =>
          ({
            ...built,
            awards: [],
            ebook: { ownedBookId: built.workKey === 'n4' ? 3 : null, requestId: null, requestStatus: null },
            audiobook: { ownedBookId: null, requestId: null, requestStatus: null },
          }) as DiscoverItem,
      ),
    })),
  );
  const discover = {
    annotateBrowse,
    feedItems: vi.fn(async (sections: DiscoverSection[]) => ({ sections })),
    isRestricted: vi.fn(() => false),
    visibleSaved: vi.fn(async (items: DiscoverItem[]) => items),
    visibleArticleWorks: vi.fn(async (items: { id: string; position: number; title: string }[]) => items),
    annotateSaved: vi.fn(async (items: DiscoverItem[]) => items),
    readerDismissals: vi.fn(async () => ({ dismissal: rows.build.dismissal })),
  };
  const browse = { latestRows: vi.fn(async () => rows), catalogueRow: vi.fn().mockResolvedValue(undefined) };
  const opinions = { forItems: vi.fn(async () => new Map()) };
  const snapshots = new Map<number, Map<string, SavedListSnapshot>>();
  const readerState = {
    savedCardIds: vi.fn(async (userId: number, ids: string[]) => new Set(ids.filter((id) => snapshots.get(userId)?.has(id)))),
    savedList: vi.fn(async (userId: number, id: string) => snapshots.get(userId)?.get(id)),
    saveList: vi.fn(async (userId: number, snapshot: SavedListSnapshot) => {
      snapshots.set(userId, new Map(snapshots.get(userId) ?? []).set(snapshot.card.id, snapshot));
    }),
    savedPage: vi.fn(async () => ({ books: [], page: 1, pageCount: 1 })),
    savedLists: vi.fn(async (userId: number, after?: unknown) =>
      after ? [] : [...(snapshots.get(userId)?.values() ?? [])].map((snapshot) => ({ snapshot, savedAt: now })),
    ),
  };
  const service = new LatestFeedService(browse as never, discover as never, opinions as never, store as never, readerState);
  return { service, rows, store, states, annotateBrowse, discover, readerState, browse };
}

describe('a named later volume', () => {
  const keys = ['w1', 'w2', 'w3', 'w4'];
  const id = 'list:web:volumes';

  function volumes() {
    const context = setup();
    const { rows, annotateBrowse, readerState, discover, service } = context;
    const web = list('web:volumes', 'web', now.toISOString(), null, keys);
    web.list.webArticle = {
      count: 4,
      entries: keys.map((key) => ({
        title: `Book ${key}`,
        author: '',
        series: null,
        key,
        ...(key === 'w1'
          ? {
              volume: {
                ...item('v1'),
                coverUrl: 'https://covers.example/v1.jpg',
                reason: { kind: 'list' as const, listTitle: 'Book v1', otherListCount: 0 },
              },
            }
          : {}),
      })),
    };
    rows.lists.push(web.list);
    rows.rows.push(web.row);
    rows.entries.set(web.list.listId, keys);
    rows.build.fit = fitScores(['w1', 'w2', 'w3', 'n1', 'n2', 'n3']);
    const read = new Map<number, Set<string>>([[reader.id, new Set(['w1'])]]);
    const hidden = new Set<string>();
    const annotate = annotateBrowse.getMockImplementation()!;
    annotateBrowse.mockImplementation((async (drafts: BrowseHeaderDraft[], user: RequestUser) =>
      (await annotate(drafts)).map((section) => ({
        ...section,
        items: section.items
          .filter(({ workKey }) => !hidden.has(workKey))
          .map((book) => (read.get(user.id)?.has(book.workKey) ? { ...book, read: true } : book)),
      }))) as never);
    const browse = { librarySettings: vi.fn(async () => ({ libraryId: null })) };
    const saved = new ReaderStateService(readerState as never, discover as never, {} as never, service, browse as never);
    const books = async (user: RequestUser) => {
      const card = (await service.latest(user, now, true)).cards.find((card) => card.id === id)!;
      return { card, keys: card.books!.map(({ workKey }) => workKey) };
    };
    const full = async (user: RequestUser) => {
      const page = await service.card(user, id, 1, now);
      return {
        ...page,
        keys: page.rest.map(({ workKey }) => workKey),
        entries: page.article!.entries.map((entry) => ('workKey' in entry ? entry.workKey : '')),
      };
    };
    const savedList = async (user: RequestUser) => (await saved.saved(user, 1, false)).lists[0];
    const forget = () => {
      rows.lists.pop();
      rows.rows.pop();
    };
    return { ...context, books, full, savedList, saved, read, hidden, forget };
  }

  it('shows it in place of the first book to a reader who has read that one, and to nobody else', async () => {
    const { books, full, service, forget } = volumes();

    const mine = await books(reader);
    const theirs = await books(other);
    // A read book is no match, so it follows the matched ones, as it did before.
    expect(mine.keys).toEqual(['w2', 'w3', 'v1', 'w4']);
    expect(theirs.keys).toEqual(keys);
    expect(mine.card.covers.map(({ workKey }) => workKey)).toContain('v1');
    expect(mine.card.covers.map(({ workKey }) => workKey)).not.toContain('w1');
    expect(theirs.card.covers.map(({ workKey }) => workKey)).not.toContain('v1');
    // Matched and counted by the first book either way.
    expect(mine.card).toMatchObject({ matched: 2, total: 4, articleTotal: 4 });
    expect(theirs.card).toMatchObject({ matched: 3, total: 4 });

    const page = await full(reader);
    // It stands on this list, so it carries the list's reason, not the one of the lookup that found it.
    expect(page.rest[0].reason).toMatchObject({ listTitle: '' });
    expect(page.keys).toEqual(['v1', 'w2', 'w3', 'w4']);
    expect(page.entries).toEqual(['v1', 'w2', 'w3', 'w4']);
    expect(page.card.covers.map(({ workKey }) => workKey)).toContain('v1');
    expect((await full(other)).entries).toEqual(keys);

    await service.save(reader, id, now);
    forget();
    expect((await full(reader)).entries).toEqual(['v1', 'w2', 'w3', 'w4']);
  });

  it('opens and saves a Collider list Latest no longer carries as its article has it', async () => {
    const { rows, full, service, readerState, browse, forget } = volumes();
    const stored = { ...rows.lists.at(-1)!, title: 'Collider: 4 best books', url: 'https://collider.com/best/' };
    const row = { ...rows.rows.at(-1)!, source: 'collider', stored };
    forget();
    browse.catalogueRow.mockResolvedValue(row);
    const page = await full(other);
    expect(page.entries).toEqual(keys);
    expect(page.card).toMatchObject({ sourceName: 'Collider', title: '4 best books', group: 'critics', articleUrl: 'https://collider.com/best/' });
    await service.save(other, id, now);
    expect(readerState.saveList.mock.calls[0][1]).toMatchObject({ best: [], article: { entries: keys.map(() => expect.anything()) } });
  });

  it('shows it on a saved list once the first book is read, after saving as before', async () => {
    const { saved, savedList, full, service, read, forget } = volumes();
    await service.save(other, id, now);
    expect((await savedList(other)).covers.map(({ workKey }) => workKey)).not.toContain('v1');

    read.set(other.id, new Set(['w1']));
    expect((await savedList(other)).covers.map(({ workKey }) => workKey)).toContain('v1');
    const withBooks = (await saved.saved(other, 1, true)).lists[0];
    expect(withBooks.books?.map(({ workKey }) => workKey)).toEqual(['v1', 'w2', 'w3', 'w4']);
    expect(withBooks.books?.[0]).toMatchObject({ tasteMatched: true });
    forget();
    const page = await full(other);
    expect(page.entries).toEqual(['v1', 'w2', 'w3', 'w4']);
    expect(page.keys).toEqual(['v1', 'w2', 'w3', 'w4']);
  });

  it('marks it read when the reader has read it too', async () => {
    const { books, read } = volumes();
    read.set(reader.id, new Set(['w1', 'v1']));
    expect((await books(reader)).card.books!.find(({ workKey }) => workKey === 'v1')).toMatchObject({ read: true });
  });

  it.each(['dismissed', 'out of reach'])('leaves the entry out when the named volume is %s', async (why) => {
    const { books, full, savedList, service, rows, hidden } = volumes();
    if (why === 'dismissed') rows.build.dismissal.mockImplementation(({ title }) => title === 'Book v1');
    else hidden.add('v1');

    const mine = await books(reader);
    expect(mine.keys).toEqual(['w2', 'w3', 'w4']);
    expect(mine.card.covers.map(({ workKey }) => workKey)).not.toContain('v1');
    expect(mine.card.covers.map(({ workKey }) => workKey)).not.toContain('w1');
    expect(mine.card.articleTotal).toBe(3);
    const page = await full(reader);
    expect(page.entries).toEqual(['w2', 'w3', 'w4']);
    expect(page.article).toMatchObject({ shown: 3, named: 3 });
    await service.save(reader, id, now);
    expect((await savedList(reader)).articleTotal).toBe(3);
    expect((await books(other)).keys).toEqual(keys);
  });

  it('records a book matched late as seen when the article first had it', async () => {
    const { service, store, rows } = volumes();
    const first = new Date(now.getTime() - 9 * DAY).toISOString();
    Object.assign(rows.lists.at(-1)!.webArticle!.entries[1], { seenAt: first });
    await service.latest(reader, now);
    const seen = store.see.mock.calls.at(-1)![0] as { id: string; seen?: Record<string, string> }[];
    expect(seen.find((card) => card.id === id)?.seen).toEqual({ w2: first });
    expect(seen.find((card) => card.id !== id)).not.toHaveProperty('seen');
  });
});

describe('LatestFeedService', () => {
  it('counts nine visible article entries in Latest, the full card, and Saved', async () => {
    const { service, rows, discover, readerState } = setup();
    const keys = Array.from({ length: 8 }, (_, index) => `w${index + 1}`);
    for (const name of ['first', 'second']) {
      const web = list(`web:${name}`, 'web', now.toISOString(), null, keys);
      web.list.webArticle = {
        count: 9,
        entries: [
          ...keys.map((key) => ({ title: `Book ${key}`, author: '', series: null, key })),
          { title: `${name} unmatched`, author: '', series: null, retryAt: now.toISOString(), misses: 0 },
        ],
      };
      rows.lists.push(web.list);
      rows.rows.push(web.row);
      rows.entries.set(web.list.listId, keys);
    }
    rows.build.fit = fitScores([...keys, 'n1', 'n2', 'n3']);
    const id = 'list:web:first';
    const secondId = 'list:web:second';
    const saved = new ReaderStateService(readerState as never, discover as never, {} as never, service, {} as never);

    const feed = await service.latest(reader, now, true);
    expect(feed.cards.find((card) => card.id === id)).toMatchObject({ total: 8, articleTotal: 9 });
    expect(feed.cards.find((card) => card.id === id)?.books?.map(({ workKey }) => workKey)).toEqual(keys);
    expect(feed.cards.find((card) => card.source === 'npr')).not.toHaveProperty('articleTotal');
    expect(discover.visibleArticleWorks).toHaveBeenCalledTimes(1);
    expect(discover.visibleArticleWorks.mock.calls[0][0]).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, position: 8 }), expect.objectContaining({ id: secondId, position: 8 })]),
    );
    expect(await service.card(reader, id, 1, now)).toMatchObject({ card: { total: 8, articleTotal: 9 }, article: { shown: 9 } });
    await service.save(reader, id, now);
    expect((await saved.saved(reader, 1)).lists[0]).toMatchObject({ total: 8, articleTotal: 9 });

    rows.build.dismissal.mockImplementation(({ title }) => title === 'first unmatched');
    discover.visibleArticleWorks.mockClear();
    await service.markOpened(reader, secondId, now);
    const updated = await service.latest(reader, now);
    expect(updated.cards.find((card) => card.id === id)).toMatchObject({ total: 8, articleTotal: 8 });
    expect(updated.opened.find((card) => card.id === secondId)).toMatchObject({ total: 8, articleTotal: 9 });
    expect(discover.visibleArticleWorks).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: secondId, position: 8 })], reader);
    expect(await service.card(reader, id, 1, now)).toMatchObject({ card: { total: 8, articleTotal: 8 }, article: { shown: 8 } });
    expect((await saved.saved(reader, 1)).lists[0]).toMatchObject({ total: 8, articleTotal: 8 });
    rows.rows = rows.rows.filter(({ id }) => id !== 'web:first');
    expect(await service.card(reader, id, 1, now)).toMatchObject({ card: { total: 8, articleTotal: 8, saved: true }, article: { shown: 8 } });
  });

  it('serves article order only in the full web list and its saved snapshot', async () => {
    const { service, rows, discover, store, readerState } = setup();
    const web = list('web:new', 'web', now.toISOString(), null, ['w1', 'w2', 'w3', 'w4']);
    const articleBook = { title: 'Platform Decay', author: '', series: 'Murderbot' };
    web.list.webArticle = {
      count: 7,
      entries: [
        { title: 'Book w1', author: '', series: null, key: 'w1' },
        { ...articleBook, retryAt: now.toISOString(), misses: 0 },
        { title: 'Another entry with the same first volume', author: '', series: null, key: 'w1' },
        ...['w2', 'w3', 'w4'].map((key) => ({ title: `Book ${key}`, author: '', series: null, key })),
      ],
    };
    rows.lists.push(web.list);
    rows.rows.push(web.row);
    rows.entries.set(web.list.listId, ['w1', 'w2', 'w3', 'w4']);
    rows.build.fit = fitScores(['w1', 'w2', 'w3', 'w4']);
    const id = 'list:web:new';
    const preview = (await service.latest(reader, now, true)).cards.find((card) => card.id === id);
    expect(preview?.total).toBe(4);
    expect(preview).not.toHaveProperty('article');
    expect(JSON.stringify(discover.annotateBrowse.mock.calls)).not.toContain('Platform Decay');
    expect(store.see.mock.calls[0][0].find((card) => card.id === id)?.entries).toEqual(['w1', 'w2', 'w3', 'w4']);

    const full = await service.card(reader, id, 1, now);
    expect(full.best).toEqual([]);
    expect(full.rest.map(({ workKey }) => workKey)).toEqual(['w1', 'w2', 'w3', 'w4']);
    expect(full.article).toMatchObject({
      shown: 5,
      named: 6,
      entries: [
        { position: 0, workKey: 'w1' },
        { position: 1, ...articleBook },
        { position: 3, workKey: 'w2' },
        { position: 4, workKey: 'w3' },
        { position: 5, workKey: 'w4' },
      ],
    });
    await service.save(reader, id, now);
    expect(readerState.saveList.mock.calls[0][1].matchedKeys).toEqual(['w1', 'w2', 'w3', 'w4']);
    rows.rows.pop();
    rows.build.dismissal.mockImplementation((work) => work.title === 'Book w4');
    discover.isRestricted.mockReturnValue(true);
    discover.visibleArticleWorks.mockResolvedValue([]);
    const saved = await service.card(reader, id, 1, now);
    expect(saved.card.articleTotal).toBe(3);
    expect(saved.article).toMatchObject({ shown: 3, named: 4 });
    expect(saved.article?.entries).not.toContainEqual(expect.objectContaining({ title: 'Platform Decay' }));
  });

  it("passes over a daily pick the reader has already requested, and sends the pick's request state", async () => {
    const { service, discover } = setup();
    const first = (await service.latest(reader, now, true)).pick!.item.workKey;
    // As the real service: only annotateSaved knows about requests.
    discover.annotateSaved.mockImplementation(async (items) =>
      items.map((book) => ({
        ...book,
        ebook: { ownedBookId: null, requestId: book.workKey === first ? 17 : null, requestStatus: book.workKey === first ? 'pending' : null },
      })),
    );
    const { pick } = await service.latest(reader, now, true);
    expect(pick).toBeDefined();
    expect(pick!.item.workKey).not.toBe(first);
  });

  it('opts into grouped books and a daily pick without changing the older feed shape', async () => {
    const { service, rows, discover } = setup();
    const npr = rows.rows[1]!;
    npr.items.push(...Array.from({ length: 25 }, (_, index) => item(`extra-${index}`)));
    const previous = await service.latest(reader, now);
    const native = discover.annotateBrowse.getMockImplementation()!;
    discover.annotateBrowse.mockImplementation(async (drafts) =>
      (await native(drafts)).map((section) => ({
        ...section,
        items: section.items.map((book) =>
          book.workKey === 'g1' ? { ...book, ebook: { ownedBookId: null, requestId: 17, requestStatus: 'pending' } } : book,
        ),
      })),
    );
    rows.build.dismissal.mockImplementation((work?: { workKey: string }) => work?.workKey === 'n2');
    const answer = await service.latest(reader, now, true);
    expect(
      answer.cards.map((card) => {
        const old = { ...card };
        delete old.books;
        delete old.group;
        return old;
      }),
    ).toEqual(previous.cards);
    expect(previous).not.toHaveProperty('pick');
    expect(previous.cards.every((card) => !('books' in card) && !('group' in card))).toBe(true);
    const preview = answer.cards.find(({ id }) => id === 'list:npr:2026:sff')!;
    expect(preview.group).toBe('critics');
    expect(preview.books).toHaveLength(20);
    expect(preview.books?.slice(0, 3).map(({ workKey }) => workKey)).toEqual(['n1', 'n3', 'n4']);
    expect(preview.books?.[0]?.matchSeed).toBe('Anathem');
    expect(preview.books?.[2]?.ebook.ownedBookId).toBe(3);
    expect(preview.covers).toHaveLength(4);
    expect(answer.pick).toBeDefined();
    expect(['g1', 'n2', 'n4']).not.toContain(answer.pick?.item.workKey);
    const later = new Date(now.getTime() + 60_000);
    expect((await service.latest(reader, later, true)).pick).toEqual(answer.pick);
    await service.markOpened(reader, preview.id, later);
    expect((await service.latest(reader, later, true)).opened[0]?.books).toHaveLength(20);
    discover.isRestricted.mockReturnValue(true);
    const restricted = await service.latest(reader, later, true);
    expect(restricted.opened[0]?.books?.[0]).not.toHaveProperty('matchSeed');
    expect(restricted.pick?.item).not.toHaveProperty('matchSeed');
    expect((await service.card(reader, preview.id, 1, now)).best[0]).not.toHaveProperty('matchSeed');
  });

  it('replaces the monthly club card while serving the old saved snapshot', async () => {
    const { service, rows } = setup();
    const month = (period: string) => ({
      id: `book_clubs:${period}`,
      source: 'book_clubs' as const,
      kind: 'list' as const,
      title: `Club picks for ${period}`,
      year: null,
      publishedAt: new Date(`${period}-01T00:00:00Z`),
      items: [item(period)],
    });
    rows.rows = [month('2026-12')];
    expect((await service.latest(reader, now)).cards).toMatchObject([
      { id: 'list:book_clubs:2026-12', kind: 'list', source: 'book_clubs', sourceName: 'Book clubs', total: 1 },
    ]);
    await service.save(reader, 'list:book_clubs:2026-12', now);
    rows.rows = [month('2027-01')];
    const january = new Date('2027-01-01T00:00:00Z');
    expect((await service.latest(reader, january)).cards.map(({ id }) => id)).toEqual(['list:book_clubs:2027-01']);
    const saved = await service.card(reader, 'list:book_clubs:2026-12', 1, january);
    expect(saved.card.saved).toBe(true);
    expect(saved.rest.map(({ workKey }) => workKey)).toEqual(['2026-12']);
    await expect(service.card(other, 'list:book_clubs:2026-12', 1, january)).rejects.toThrow(NotFoundException);
  });

  it('counts whole rows without request availability and looks it up only for the books a page shows', async () => {
    const { service, rows, discover } = setup();
    rows.rows = [{ id: 'book_clubs:past', kind: 'list', source: 'book_clubs', title: 'Book club picks so far', year: null, items: [item('past')] }];
    await service.card(reader, 'list:book_clubs:past', 1, now);
    expect(discover.annotateBrowse.mock.calls.every((call) => (call as unknown[])[5] === false)).toBe(true);
    expect(discover.annotateSaved).toHaveBeenCalled();
  });

  it('lets the long-lived past card be opened and saved using the normal Latest state', async () => {
    const { service, rows } = setup();
    rows.rows = [{ id: 'book_clubs:past', kind: 'list', source: 'book_clubs', title: 'Book club picks so far', year: null, items: [item('past')] }];
    const id = 'list:book_clubs:past';
    expect((await service.latest(reader, now)).cards[0].id).toBe(id);
    await service.markOpened(reader, id, now);
    const later = new Date(now.getTime() + 150 * DAY);
    expect((await service.latest(reader, later)).opened[0].id).toBe(id);
    await service.save(reader, id, later);
    expect((await service.latest(reader, later)).cards[0]).toMatchObject({ id, saved: true });
  });

  it('refreshes the single consensus card and its detail as the visible web lists change', async () => {
    const { service, rows } = setup();
    const web = (site: string, keys: string[]) => {
      const entry = list(`web:${site}`, 'web', null, null, keys);
      entry.list.url = `https://${site}.example/list`;
      rows.lists.push(entry.list);
      rows.rows.push(entry.row);
      return entry;
    };
    web('first', ['shared', 'unique']);
    const second = web('second', ['shared']);
    rows.build.fit = fitScores(['shared'], { 'w:shared': 'Tress of the Emerald Sea' });
    const first = await service.latest(reader, now);
    expect(first.cards.filter(({ id }) => id === 'web:consensus')).toMatchObject([
      { kind: 'web_consensus', total: 1, matched: 1, links: [{ url: 'https://first.example/list' }, { url: 'https://second.example/list' }] },
    ]);
    expect(first.cards.find(({ id }) => id === 'web:consensus')).not.toHaveProperty('reason');
    const detail = await service.card(reader, 'web:consensus', 1, now);
    expect(detail.card).not.toHaveProperty('reason');
    expect(detail.rest).toMatchObject([{ title: 'Book shared', webSiteCount: 2 }]);

    web('third', ['shared']);
    second.row.items = [];
    const next = await service.latest(reader, new Date(now.getTime() + 1));
    expect(next.cards.filter(({ id }) => id === 'web:consensus')).toMatchObject([
      { total: 1, links: [{ url: 'https://first.example/list' }, { url: 'https://third.example/list' }] },
    ]);
  });

  it('opens and saves the web consensus card and serves its snapshot after consensus disappears', async () => {
    const { service, rows, readerState } = setup();
    const first = list('web:first', 'web', null, null, ['shared', 'unique']);
    const second = list('web:second', 'web', null, null, ['shared']);
    first.list.url = 'https://first.example/list';
    second.list.url = 'https://second.example/list';
    rows.lists.push(first.list, second.list);
    rows.rows.push(first.row, second.row);

    const id = 'web:consensus';
    const live = await service.card(reader, id, 1, now);
    expect(live.card).toMatchObject({ id, kind: 'web_consensus', total: 1 });
    expect(live.best).toEqual([]);
    expect(live.rest).toMatchObject([{ workKey: 'shared', webSiteCount: 2 }]);

    await service.save(reader, id, now);
    expect(readerState.saveList).toHaveBeenCalledWith(reader.id, {
      card: { ...live.card, group: 'web' },
      best: [],
      rest: live.rest,
      matchedKeys: [],
    });
    expect((await service.card(reader, id, 1, now)).card.saved).toBe(true);

    await readerState.saveList(reader.id, {
      card: { ...live.card, reason: { kind: 'seed', title: 'Tress of the Emerald Sea' } },
      best: [],
      rest: live.rest,
      matchedKeys: [],
    });
    second.row.items = [];
    expect((await service.latest(reader, now)).cards.some((card) => card.id === id)).toBe(false);
    expect(await service.card(reader, id, 1, now)).toEqual({ ...live, card: { ...live.card, saved: true } });
    await expect(service.card(other, id, 1, now)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('ranks once, then serves the same order without counting again until something changes', async () => {
    const { service, annotateBrowse, store } = setup();
    const first = await service.latest(reader, now);
    // Two of three Guardian books match and it came out two days ago, so it leads the older NPR list.
    expect(first.cards.map(({ id }) => id)).toEqual(['list:guardian:a', 'list:npr:2026:sff']);
    expect(first.cards[1]).toMatchObject({ matched: 3, total: 4, inLibrary: 1, dated: 'year', link: { kind: 'list', list: 'npr' } });
    expect(first.cards[0]).toMatchObject({
      title: 'Guardian:a',
      sourceName: 'The Guardian',
      dated: 'published',
      articleUrl: 'https://example.org/guardian:a',
    });

    const again = await service.latest(reader, new Date(now.getTime() + DAY));
    expect(again).toEqual(first);
    expect(annotateBrowse).toHaveBeenCalledTimes(1);
    expect(store.saveState).toHaveBeenCalledTimes(1);
  });

  it('lifts the club card by the strongest affinity among the club lists it gathers', async () => {
    const club = (id: string) => ({ id, kind: 'list' as const, source: 'book_clubs' as const, title: id, year: null, items: [item(id)] });
    const order = async (current: number, past: number) => {
      const { service, rows } = setup();
      rows.rows = [club('book_clubs:2026-12'), club('book_clubs:past')];
      // The weaker club on each card must not decide.
      const lists = { 'club:4170:2026-12': 0.01, 'club:1865:2026-12': current, 'club:4170:2026-10': -0.01, 'club:1865:2026-11': past };
      Object.assign(rows.build.fit, { lists });
      return (await service.latest(reader, now)).cards.map(({ id }) => id);
    };
    expect(await order(0.4, -0.4)).toEqual(['list:book_clubs:2026-12', 'list:book_clubs:past']);
    expect(await order(-0.4, 0.4)).toEqual(['list:book_clubs:past', 'list:book_clubs:2026-12']);
  });

  it('ranks equal lists by saved affinity and keeps their original order when affinity is neutral', async () => {
    const { service, rows } = setup();
    const equal = ['a', 'b', 'c'].map((suffix) => {
      const keys = [`${suffix}1`, `${suffix}2`];
      const entry = list(`guardian:${suffix}`, 'guardian', now.toISOString(), null, keys);
      rows.entries.set(entry.list.listId, keys);
      return entry;
    });
    rows.lists = equal.map(({ list }) => list);
    rows.rows = equal.map(({ row }) => row);
    const fit = fitScores(rows.rows.flatMap(({ items }) => items.map(({ workKey }) => workKey)));
    rows.build.fit = fit;
    const order = async () => (await service.latest(reader, now)).cards.map(({ id }) => id);
    const baseline = ['list:guardian:a', 'list:guardian:b', 'list:guardian:c'];
    expect(await order()).toEqual(baseline);

    rows.build.generatedAt = '2026-12-26T01:00:00.000Z';
    rows.build.fit = {
      ...tasteFit(
        [],
        new Map([
          ['guardian:a', -0.25],
          ['guardian:c', 0.25],
        ]),
      ),
      ...fit,
    };
    expect(await order()).toEqual(['list:guardian:c', 'list:guardian:b', 'list:guardian:a']);

    rows.build.generatedAt = '2026-12-26T02:00:00.000Z';
    rows.build.fit = {
      ...tasteFit(
        [],
        new Map([
          ['guardian:a', 0],
          ['guardian:c', 0],
        ]),
      ),
      ...fit,
    };
    expect(await order()).toEqual(baseline);
  });

  it('ranks again when a turned-down book leaves a list, and drops a list left with one match', async () => {
    const { service, rows } = setup();
    await service.latest(reader, now);
    rows.rows[0] = { ...rows.rows[0], items: rows.rows[0].items.filter(({ workKey }) => workKey !== 'g2') };
    const after = await service.latest(reader, new Date(now.getTime() + 60_000));
    expect(after.cards.map(({ id }) => id)).toEqual(['list:npr:2026:sff']);
    expect(after.rankedAt).not.toBe(now.toISOString());
  });

  it('ranks again after a week even with nothing new', async () => {
    const { service, store } = setup();
    await service.latest(reader, now);
    await service.latest(reader, new Date(now.getTime() + 8 * DAY));
    expect(store.saveState).toHaveBeenCalledTimes(2);
  });

  it('moves an opened card to Opened before for that reader only, without ranking again', async () => {
    const { service, store } = setup();
    await service.latest(reader, now);
    await service.markOpened(reader, 'list:guardian:a', new Date(now.getTime() + 1000));
    const mine = await service.latest(reader, new Date(now.getTime() + 2000));
    expect(mine.cards.map(({ id }) => id)).toEqual(['list:npr:2026:sff']);
    expect(mine.opened).toEqual([expect.objectContaining({ id: 'list:guardian:a', openedAt: new Date(now.getTime() + 1000).toISOString() })]);
    expect(store.saveState).toHaveBeenCalledTimes(1);

    const theirs = await service.latest(other, new Date(now.getTime() + 3000));
    expect(theirs.cards.map(({ id }) => id)).toEqual(['list:guardian:a', 'list:npr:2026:sff']);
    expect(theirs.opened).toEqual([]);
    expect(store.state).toHaveBeenCalledWith(other.id);
  });

  it('opens a card with its matches first and the rest in list order', async () => {
    const { service } = setup();
    await service.latest(reader, now);
    const page = await service.card(reader, 'list:npr:2026:sff', 1, now);
    expect(page.best.map(({ workKey }) => workKey)).toEqual(['n1', 'n2', 'n3']);
    expect(page.rest.map(({ workKey }) => workKey)).toEqual(['n4']);
    expect(page.best[0].matchSeed).toBe('Anathem');
    expect(page.best[0].signals?.[0]).toEqual({ kind: 'seeds', seedTitle: 'Anathem', otherSeedCount: 0 });
    expect(page.best[1].signals).toBeUndefined();
    expect(page).toMatchObject({ page: 1, pageCount: 1, card: { id: 'list:npr:2026:sff', matched: 3 } });
    await expect(service.card(reader, 'list:gone', 1, now)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('keeps an opened saved card in the feed and serves its snapshot after pruning', async () => {
    const { service, rows, discover } = setup();
    const cardId = 'list:npr:2026:sff';
    await service.latest(reader, now);
    await service.save(reader, cardId, now);
    await service.markOpened(reader, cardId, now);
    const feed = await service.latest(reader, now);
    expect(feed.opened).toEqual([]);
    expect(feed.cards.find(({ id }) => id === cardId)?.saved).toBe(true);
    expect((await service.card(reader, cardId, 1, now)).card.saved).toBe(true);

    rows.rows.pop();
    rows.lists.pop();
    const page = await service.card(reader, cardId, 1, now);
    expect(page.card).toMatchObject({ id: cardId, source: 'npr', total: 4, matched: 3, saved: true });
    expect(page.best.map(({ workKey }) => workKey)).toEqual(['n1', 'n2', 'n3']);
    expect(page.rest.map(({ workKey }) => workKey)).toEqual(['n4']);
    await expect(service.card(other, cardId, 1, now)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.save(reader, cardId, now)).rejects.toBeInstanceOf(NotFoundException);

    discover.isRestricted.mockReturnValue(true);
    discover.visibleSaved.mockImplementation(async (items) => items.filter(({ workKey }) => workKey === 'n4'));
    const restricted = await service.card(reader, cardId, 1, now);
    expect(restricted.card).toMatchObject({ total: 1, matched: 0, covers: [{ workKey: 'n4' }] });
    expect(restricted.best).toEqual([]);
    expect(restricted.rest.map(({ workKey }) => workKey)).toEqual(['n4']);
  });

  it('does not name the book behind the matches to a reader with content limits', async () => {
    const { service, discover, rows } = setup();
    rows.build.fit = fitScores(['g1', 'g2', 'n1', 'n2', 'n3'], { 'w:n1': 'Anathem', 'w:n2': 'Anathem' });
    const open = await service.card(reader, 'list:npr:2026:sff', 1, now);
    expect(open.card.reason).toEqual({ kind: 'seed', title: 'Anathem' });
    expect(open.restricted).toBe(false);
    discover.isRestricted.mockReturnValue(true);
    const limited = await service.latest(other, now);
    expect(limited.cards.find(({ id }) => id === 'list:npr:2026:sff')?.reason).toBeUndefined();
    const limitedPage = await service.card(other, 'list:npr:2026:sff', 1, now);
    expect(limitedPage.restricted).toBe(true);
    expect(limitedPage.card.reason).toBeUndefined();
    expect((await service.card(other, 'list:npr:2026:sff', 1, now)).best[0].signals).toBeUndefined();
  });

  it('builds an opened card from the books the reader can see now, keeping the date the feed gave it', async () => {
    const { service, rows } = setup();
    const feed = await service.latest(reader, now);
    const shown = feed.cards.find(({ id }) => id === 'list:npr:2026:sff')!;
    rows.rows[1] = { ...rows.rows[1], items: rows.rows[1].items.filter(({ workKey }) => workKey !== 'n1') };
    const page = await service.card(reader, 'list:npr:2026:sff', 1, new Date(now.getTime() + DAY));
    expect(page.card.covers.map(({ workKey }) => workKey)).not.toContain('n1');
    expect(page.card).toMatchObject({ total: 3, matched: 2, datedAt: shown.datedAt, dated: shown.dated });
  });

  it('keeps matches past the first page of best matches in the rest of the list', async () => {
    const { service, rows } = setup();
    const keys = Array.from({ length: 53 }, (_, index) => `m${index}`);
    rows.rows[1] = { ...rows.rows[1], items: keys.map(item) };
    rows.build.fit = fitScores(keys);
    const page = await service.card(reader, 'list:npr:2026:sff', 1, now);
    expect(page.best).toHaveLength(50);
    expect(page.rest.map(({ workKey }) => workKey)).toEqual(['m50', 'm51', 'm52']);
  });

  it('skips counting lists past their window that got nothing new', async () => {
    const { service, rows, annotateBrowse } = setup();
    const old = list('npr:2020:sff', 'npr', null, 2020, ['n1', 'n2']);
    rows.lists.push(old.list);
    rows.rows.push(old.row);
    rows.entries.set('npr:2020:sff', ['n1', 'n2']);
    await service.latest(reader, now);
    expect(annotateBrowse.mock.calls[0][0].map(({ id }: BrowseHeaderDraft) => id)).toEqual(['guardian:a', 'npr:2026:sff']);
  });

  it('describes a card that is not in the feed when it is opened from elsewhere', async () => {
    const { service, rows } = setup();
    rows.build.fit = fitScores([]);
    const page = await service.card(reader, 'list:npr:2026:sff', 9, now);
    expect(page).toMatchObject({ page: 1, best: [], card: { id: 'list:npr:2026:sff', matched: 0, total: 4 } });
    expect(page.rest).toHaveLength(4);
  });

  it('turns a made row into a made card named after the reason, and skips rows that are not made lists', async () => {
    const { service, rows } = setup();
    const seed = { title: 'Mistborn', authors: ['Brandon Sanderson'] };
    rows.build.events.push({ kind: 'rated', rating: 5, ...seed });
    rows.rows.push(
      {
        id: `more_like:${workKey(seed)}`,
        kind: 'more_like',
        source: 'for_you',
        title: 'More like Mistborn',
        seed: { title: 'Mistborn' },
        year: null,
        items: ['m1', 'm2', 'm3', 'm4'].map(item),
      },
      { id: 'for_you', kind: 'for_you', source: 'for_you', title: 'For you', year: null, items: ['f1', 'f2', 'f3', 'f4'].map(item) },
    );
    const feed = await service.latest(reader, now);
    const made = feed.cards.find(({ kind }) => kind === 'made');
    expect(made).toMatchObject({ source: 'made_for_you', matched: 4, reason: { kind: 'rated', title: 'Mistborn', rating: 5 }, dated: 'first_seen' });
    expect(made).not.toHaveProperty('link');
    expect(feed.cards.some(({ id }) => id === 'made:for_you')).toBe(false);
  });
});

describe('latestDraft', () => {
  it('dates Hardcover trending by when its books were first seen, not by each fetch', () => {
    const trending = list('hardcover:trending', 'hardcover', now.toISOString(), null, ['h1']);
    const draft = latestDraft(trending.row, new Map([[trending.list.listId, { ...trending.list, title: 'Hardcover: trending this month' }]]), []);
    expect(draft).toMatchObject({ publishedAt: null, title: 'Trending this month', sourceName: 'Hardcover readers' });
  });

  it('names a web list by its site and sends the reader to the page itself', () => {
    const found = list('web:abc', 'web', '2026-12-10T00:00:00.000Z', null, ['w1']);
    const stored = {
      ...found.list,
      title: 'Example Reviews: best fantasy of 2026',
      url: 'https://reviews.example/best-fantasy',
      lane: 'fantasy' as const,
    };
    const draft = latestDraft({ ...found.row, source: 'web' }, new Map([[stored.listId, stored]]), []);
    expect(draft).toEqual({
      id: 'list:web:abc',
      kind: 'list',
      source: 'web',
      sourceName: 'Example Reviews',
      title: 'Best fantasy of 2026',
      publishedAt: new Date('2026-12-10T00:00:00.000Z'),
      year: null,
      lane: 'fantasy',
      articleUrl: 'https://reviews.example/best-fantasy',
    });
    const undated = latestDraft(
      { ...found.row, source: 'web' },
      new Map([[stored.listId, { ...stored, title: 'No site name', publishedAt: null }]]),
      [],
    );
    expect(undated).toMatchObject({ sourceName: 'reviews.example', title: 'No site name', publishedAt: null });
  });

  it('links an award year to the year chips and its Wikipedia page', () => {
    const row: BrowseHeaderDraft = {
      id: 'award:hugo',
      kind: 'award',
      source: 'awards',
      awardId: 'hugo',
      title: 'Hugo Award 2026',
      year: 2026,
      items: [],
    };
    expect(latestDraft(row, new Map(), [])).toMatchObject({
      id: 'award:hugo:2026',
      source: 'award',
      sourceName: 'Hugo Award',
      month: 8,
      link: { kind: 'award', awardId: 'hugo', year: 2026 },
      articleUrl: 'https://en.wikipedia.org/wiki/Hugo_Award_for_Best_Novel',
    });
  });
});
