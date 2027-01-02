import { createHash } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';

import { Inject, Injectable } from '@nestjs/common';

import { chunk } from '../../../common/utils/batch.utils';
import { normalizeAudibleDomain } from '../../../common/utils/metadata-provider-hosts.utils';
import { LibraryService } from '../../library/library.service';
import { ProviderConfigService } from '../../metadata-preferences/provider-config.service';
import { UserService } from '../../user/user.service';
import { DiscoverReadingRepository } from '../discover-reading.repository';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { DiscoverTitlesService } from '../discover-titles.service';
import { DAY_MS, DISCOVER_CACHE_TTL_MS, DISCOVER_IDLE_MS } from '../discover.constants';
import type { QueuedFeelBook } from '../feel/feel.service';
import { HARDCOVER_REVIEWS, MIN_REVIEW_CHARACTERS } from '../feel/reader-reviews';
import type { LikedWork } from '../pipeline/liked-work';
import { ownFeelBooks } from '../pipeline/own-feel-books';
import { isOfferedTitle, opensItsSeries, primarySeries } from '../pipeline/pick-filter';
import type { ReadingRow } from '../pipeline/seed-selection';
import { selectPool } from '../pipeline/taste-pool';
import { workKey } from '../pipeline/work-identity';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { DiscoverSourceError } from '../providers/discover-source';
import { tasteBooks, tasteLikes, type TasteBook } from '../tastes/taste-books';
import { inTurns } from './in-turns';
import { LibraryBooksRepository } from './library-books.repository';
import { keyedVolume, languageOf, LibraryUnits, mainLanguage, tierOf, type KeyedVolume, type LibraryUnit, type LibraryVolume } from './library-units';

/** Which books stand on each list, by series or standalone book and language. */
export const LIBRARY_LISTS = 'library-lists';
/** The store titles of those books, each once, by work key. */
export const LIBRARY_TITLES = 'library-titles';
/** Lists one build reads, and lists the server keeps for each language. */
export const MAX_READER_LISTS = 3_000;
const MAX_KEPT_LISTS = 10_000;
/** Books of the lists one build takes in, those beside the most liked books first. */
export const MAX_LIBRARY_BOOKS = 5_000;
const READERS_PER_PASS = 20;
const READ_SIZE = 500;
const NO_LIST_RETRY_MS = 30 * DAY_MS;
/** A place on a list counts half at this depth. */
const PLACE_HALVES_AT = 20;

export interface ListedBook {
  /** Its work key. */
  key: string;
  place: number;
}

export interface SavedLibraryList {
  region: string;
  checkedAt: number;
  /** The edition whose list it is. Null when Audible has no list for the unit. */
  from: DiscoverTitle | null;
  books: ListedBook[];
}

export interface DueList {
  /** Where it is saved. */
  id: string;
  unit: LibraryUnit;
  language: string;
  /** The readers who liked it. */
  likedBy: number[];
}

/** A book some readers have an opinion of, as it is queued for its record. */
export interface OwnBook {
  book: QueuedFeelBook;
  seriesName: string | null;
  readers: number[];
}

/** What the server prepares for the readers who opened Discover of late. */
export interface FillPlan {
  readers: number[];
  /** The books readers liked first, then the others they have an opinion of. */
  own: OwnBook[];
  lists: DueList[];
}

/** One saved list of a reader's library. */
export interface ReaderList {
  unit: LibraryUnit;
  from: DiscoverTitle;
  books: ListedBook[];
}

type Turn = () => Promise<void>;
type Titles = Pick<DiscoverTitlesService, 'matchTitle' | 'similarTo' | 'firstInSeries'>;

/** One "readers also bought" list for each series or standalone book of the library, kept so that a build asks for none. */
@Injectable()
export class LibraryListsService {
  constructor(
    private readonly library: LibraryBooksRepository,
    private readonly reading: DiscoverReadingRepository,
    @Inject(DiscoverTitlesService) private readonly titles: Titles,
    private readonly cache: DiscoverStoreRepository,
    private readonly providers: ProviderConfigService,
    @Inject(UserService) private readonly users: Pick<UserService, 'findByIdWithPermissions'>,
    @Inject(LibraryService) private readonly libraries: Pick<LibraryService, 'findAccessibleLibraryIds'>,
  ) {}

  async wanted(now: Date): Promise<DueList[]> {
    return (await this.plan(now)).lists;
  }

  /** The own books, and every list the server should keep: for liked books first, then read ones, then the rest. In each part readers take turns. */
  async plan(now: Date): Promise<FillPlan> {
    const readers = await this.cache.recentSummaries(new Date(now.getTime() - DISCOVER_IDLE_MS), READERS_PER_PASS);
    if (!readers.length) return { readers: [], own: [], lists: [] };
    // Keyed once for all readers, a page at a time.
    const all: KeyedVolume[] = [];
    for await (const page of this.library.pages()) all.push(...page.flatMap((volume) => keyedVolume(volume) ?? []));
    const liked: DueList[][] = [];
    const read: DueList[][] = [];
    const rest = new Map<string, DueList>();
    const likedBooks: OwnBook[][] = [];
    const otherBooks: OwnBook[][] = [];
    for (const { userId } of readers) {
      await yieldTurn();
      const rows = await this.reading.readingRows(userId);
      const [likes, dismissed] = await Promise.all([this.cache.likes(userId), this.cache.dismissals(userId)]);
      const counted = tasteLikes(likes, rows);
      const books = tasteBooks(selectPool(rows, counted, now, dismissed, { includeReading: true, readerSignals: true }), rows);
      const units = unitsOfKeyed(all, rows, counted, books);
      const language = mainLanguage(units);
      const lists = units.map((unit) => ({ id: listId(unit, language), unit, language, likedBy: tierOf(unit) === 0 ? [userId] : [] }));
      const ofTier = (tier: number) => lists.filter(({ unit }) => tierOf(unit) === tier);
      liked.push(ofTier(0));
      read.push(ofTier(1));
      for (const list of ofTier(2)) if (!rest.has(list.id)) rest.set(list.id, list);
      const own = (of: TasteBook[]) =>
        ownFeelBooks(of, rows, new Map()).map((book, index): OwnBook => ({
          book: { ...book, queuedWhileOn: true },
          seriesName: of[index].seriesName,
          readers: [userId],
        }));
      likedBooks.push(own(books.filter(({ verdict }) => verdict > 0)));
      otherBooks.push(own(books.filter(({ verdict }) => verdict <= 0)));
    }
    const lists = new Map<string, DueList>();
    for (const list of [...inTurns(liked), ...inTurns(read), ...rest.values()]) {
      const known = lists.get(list.id);
      if (known) known.likedBy.push(...list.likedBy);
      else lists.set(list.id, list);
    }
    const own = new Map<string, OwnBook>();
    for (const book of [...inTurns(likedBooks), ...inTurns(otherBooks)]) {
      const known = own.get(workKey(book.book));
      if (known) known.readers.push(...book.readers);
      else own.set(workKey(book.book), book);
    }
    return { readers: readers.map(({ userId }) => userId), own: [...own.values()], lists: [...lists.values()].slice(0, MAX_KEPT_LISTS) };
  }

  /** Those without a list from this store, or with one that is out of date. */
  async due(wanted: readonly DueList[], region: string, now: number): Promise<DueList[]> {
    const due: DueList[] = [];
    for (const page of chunk(wanted, READ_SIZE)) {
      const ids = page.map(({ id }) => id);
      const saved = await this.cache.getManyEmptied<SavedLibraryList>('feel', LIBRARY_LISTS, ids, [['books']]);
      due.push(...page.filter(({ id }) => isDue(saved.get(id), region, now)));
    }
    return due;
  }

  /** Asks Audible for one list and saves it. True when there is one. `turn` spaces the lookups after the first. */
  async lookUp({ id, unit, language }: DueList, region: string, turn: Turn = () => Promise.resolve()): Promise<boolean> {
    const found = await this.listOf(unit, language, region, turn);
    const titles = new Map<string, DiscoverTitle>();
    const books: ListedBook[] = [];
    for (const [place, similar] of (found?.similar ?? []).entries()) {
      const title = await this.firstOf(similar, region, turn);
      const key = title && workKey(title);
      if (!key || titles.has(key)) continue;
      titles.set(key, title);
      books.push({ key, place });
    }
    await this.cache.setMany('feel', LIBRARY_TITLES, titles);
    const row: SavedLibraryList = { region, checkedAt: Date.now(), from: found ? { ...found.from, description: null } : null, books };
    await this.cache.set('feel', LIBRARY_LISTS, id, row);
    return !!found;
  }

  /**
   * The books most worth a record, best first: those beside the most liked books, one for each reader in turn, then those
   * on several lists of any kind. In each group the ones whose saved reader reviews an AI may read go first, as they need no
   * request to Hardcover.
   */
  async *worthARecord(wanted: readonly DueList[]): AsyncGenerator<{ work: { title: string; authors: string[] }; title: DiscoverTitle }[]> {
    const lists = new Map<string, number>();
    const besideOf = new Map<number, Map<string, number>>();
    for (const page of chunk(wanted, READ_SIZE)) {
      const likedBy = new Map(page.map((list) => [list.id, list.likedBy]));
      for (const [id, { books }] of await this.cache.getMany<SavedLibraryList>('feel', LIBRARY_LISTS, [...likedBy.keys()])) {
        for (const { key } of books) lists.set(key, (lists.get(key) ?? 0) + 1);
        for (const reader of likedBy.get(id)!) {
          const beside = besideOf.get(reader) ?? new Map<string, number>();
          besideOf.set(reader, beside);
          for (const { key, place } of books) beside.set(key, (beside.get(key) ?? 0) + placeShare(place));
        }
      }
    }
    const ranked = (of: ReadonlyMap<string, number>) =>
      [...of].sort(([a, x], [b, y]) => y - x || lists.get(b)! - lists.get(a)! || (a < b ? -1 : 1)).map(([key]) => key);
    const beside = new Set(inTurns([...besideOf.values()].map(ranked)));
    const several = ranked(new Map([...lists].filter(([key, count]) => count > 1 && !beside.has(key))));
    for (const group of [[...beside], several]) {
      for (const keys of chunk(await this.reviewedFirst(group), READ_SIZE)) {
        const titles = await this.titlesOf(keys);
        const page = keys.flatMap((key) => titles.get(key) ?? []).map((title) => ({ work: { title: title.title, authors: title.authors }, title }));
        if (page.length) yield page;
      }
    }
  }

  /** These keys with the books whose saved reader reviews an AI may read first, each part in its order. */
  async reviewedFirst(keys: string[]): Promise<string[]> {
    const saved = new Set<string>();
    for (const page of chunk(keys, READ_SIZE)) {
      const reviewed = await this.cache.keysWithLongText('feel', HARDCOVER_REVIEWS, page, {
        list: 'reviews',
        field: 'text',
        minLength: MIN_REVIEW_CHARACTERS,
      });
      for (const key of reviewed) saved.add(key);
    }
    return [...keys.filter((key) => saved.has(key)), ...keys.filter((key) => !saved.has(key))];
  }

  /** The saved lists of the books this reader may open or has an opinion of. Nothing is asked for. */
  async forReader(userId: number, rows: readonly ReadingRow[], liked: readonly LikedWork[], books: readonly TasteBook[]): Promise<ReaderList[]> {
    const { audible } = await this.providers.getConfig();
    const region = normalizeAudibleDomain(audible.domain);
    const user = await this.users.findByIdWithPermissions(userId);
    const own: LibraryVolume[] = [];
    if (user) {
      const access = { libraryIds: await this.libraries.findAccessibleLibraryIds(user), contentFilters: user.contentFilters };
      for await (const page of this.library.pages(access)) own.push(...page);
    }
    const units = unitsOf(own, rows, liked, books);
    const language = mainLanguage(units);
    const lists: ReaderList[] = [];
    for (const page of chunk(units.slice(0, MAX_READER_LISTS), READ_SIZE)) {
      const byId = new Map(page.map((unit) => [listId(unit, language), unit]));
      const saved = await this.cache.getMany<SavedLibraryList>('feel', LIBRARY_LISTS, [...byId.keys()]);
      for (const [id, unit] of byId) {
        const row = saved.get(id);
        if (row?.from && row.region === region) lists.push({ unit, from: row.from, books: row.books });
      }
    }
    return lists;
  }

  /** By work key. */
  async titlesOf(keys: readonly string[]): Promise<Map<string, DiscoverTitle>> {
    const found = new Map<string, DiscoverTitle>();
    for (const page of chunk(keys, READ_SIZE)) {
      for (const [key, title] of await this.cache.getMany<DiscoverTitle>('feel', LIBRARY_TITLES, page)) found.set(key, title);
    }
    return found;
  }

  /** The first volume's list, or a later one's when that has none, from an edition in the reader's language. */
  private async listOf(
    { volumes }: LibraryUnit,
    language: string,
    region: string,
    turn: Turn,
  ): Promise<{ from: DiscoverTitle; similar: DiscoverTitle[] } | null> {
    for (const volume of volumes) {
      const own = languageOf(volume.language);
      const byBook = own && own !== language ? null : inLanguage(await this.titles.matchTitle(volume, region), language);
      const found = byBook && (await this.similarFrom(byBook, language, region, turn));
      if (found && !isMostlyForeign(found.similar, language)) return found;
      if (byBook && !found) continue;
      await turn();
      const byName = inLanguage(
        await this.titles.matchTitle({ title: plainTitle(volume.title), authors: volume.authors, audibleId: null }, region),
        language,
      );
      const better = byName && (await this.similarFrom(byName, language, region, turn));
      if (better ?? found) return better ?? found;
    }
    return null;
  }

  /** The list of the first of its series, or of the book itself when that one has none. */
  private async similarFrom(match: DiscoverTitle, language: string, region: string, turn: Turn) {
    const series = primarySeries(match);
    const tries = [match];
    if (series?.asin && !opensItsSeries(match)) {
      await turn();
      const first = (await this.titles.firstInSeries(series.asin, region)).filter((title) => inLanguage(title, language)).sort(mostRated)[0];
      if (first) tries.unshift(first);
    }
    for (const from of tries) {
      await turn();
      const similar = await this.titles.similarTo(from.asin, region);
      if (similar.length) return { from, similar };
    }
    return null;
  }

  /** The title to offer for a book on a list: itself, or the first of its series. */
  private async firstOf(title: DiscoverTitle, region: string, turn: Turn): Promise<DiscoverTitle | null> {
    if (opensItsSeries(title)) return isOfferedTitle(title) ? title : null;
    const asin = primarySeries(title)?.asin;
    if (!asin) return null;
    await turn();
    try {
      return (await this.titles.firstInSeries(asin, region)).filter(isOfferedTitle).sort(mostRated)[0] ?? null;
    } catch (error) {
      if (!(error instanceof DiscoverSourceError) || error.scope === 'source') throw error;
      return null;
    }
  }
}

/** How much one place on a list counts, from 1 at its top. */
export function placeShare(place: number): number {
  return 1 / (1 + place / PLACE_HALVES_AT);
}

export function listId({ key }: LibraryUnit, language: string): string {
  return createHash('sha256').update(`${language}\n${key}`).digest('hex').slice(0, 32);
}

export function unitsOf(
  library: readonly LibraryVolume[],
  rows: readonly ReadingRow[],
  liked: readonly LikedWork[],
  books: readonly TasteBook[],
): LibraryUnit[] {
  return unitsOfKeyed(
    library.flatMap((volume) => keyedVolume(volume) ?? []),
    rows,
    liked,
    books,
  );
}

function unitsOfKeyed(
  library: readonly KeyedVolume[],
  rows: readonly ReadingRow[],
  liked: readonly LikedWork[],
  books: readonly TasteBook[],
): LibraryUnit[] {
  const units = new LibraryUnits();
  units.addReader(rows, liked);
  for (const volume of library) units.addKeyed(volume);
  return units.ranked(books);
}

function isDue(saved: SavedLibraryList | undefined, region: string, now: number): boolean {
  return !saved || saved.region !== region || now - saved.checkedAt >= (saved.from ? DISCOVER_CACHE_TTL_MS : NO_LIST_RETRY_MS);
}

function inLanguage(title: DiscoverTitle | null, language: string): DiscoverTitle | null {
  return title && languageOf(title.language) === language ? title : null;
}

function isMostlyForeign(similar: readonly DiscoverTitle[], language: string): boolean {
  return similar.filter((title) => title.language !== null && !inLanguage(title, language)).length * 2 > similar.length;
}

/** A foreign copy often has the original title in square brackets. */
function plainTitle(title: string): string {
  const original = /\[([^\]]+)\]/.exec(title)?.[1];
  return (original ?? title.split(/[([]/)[0]).trim() || title;
}

function mostRated(a: DiscoverTitle, b: DiscoverTitle): number {
  return b.ratingCount - a.ratingCount;
}
