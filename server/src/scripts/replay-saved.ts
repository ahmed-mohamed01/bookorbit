import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { RequestUser } from '../common/types/request-user';
import { libraries, userLibraryAccess } from '../db/schema';
import type * as schema from '../db/schema';
import { LibraryBooksRepository } from '../modules/recommendations/candidates/library-books.repository';
import { LIBRARY_LISTS, LIBRARY_TITLES } from '../modules/recommendations/candidates/library-lists.service';
import type { LibraryVolume } from '../modules/recommendations/candidates/library-units';
import { ProviderConfigService } from '../modules/metadata-preferences/provider-config.service';
import { indexAwardMentions } from '../modules/recommendations/awards/award-mentions.service';
import { AwardStoreRepository } from '../modules/recommendations/awards/award-store.repository';
import { savedCommunityLists } from '../modules/recommendations/browse/highly-recommended';
import type { DiscoverCache, DiscoverCacheKind } from '../modules/recommendations/discover-cache';
import { DiscoverLearningRepository } from '../modules/recommendations/discover-learning.repository';
import { DiscoverOwnershipRepository, type OwnershipCandidate } from '../modules/recommendations/discover-ownership.repository';
import { DiscoverReadingRepository } from '../modules/recommendations/discover-reading.repository';
import { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { GuardianClient } from '../modules/recommendations/lists/guardian.client';
import { discoverListsConfig } from '../modules/recommendations/lists/list.config';
import { ListStoreRepository } from '../modules/recommendations/lists/list-store.repository';
import { ReaderStateRepository } from '../modules/recommendations/reader-state/reader-state.repository';
import { discoverProviderCache } from '../modules/recommendations/schema/discover.schema';
import { TasteStoreRepository } from '../modules/recommendations/tastes/taste-store.repository';
import { tierWork } from '../modules/recommendations/tiers/tier-matching';
import { tierStats } from '../modules/recommendations/tiers/tier-score';
import { TierStoreRepository } from '../modules/recommendations/tiers/tier-store.repository';
import { WEB_LIST_MAX_AGE_MS, WEB_LISTS_SHOWN } from '../modules/recommendations/web/web-lists.config';
import { UserRepository } from '../modules/user/user.repository';
import type { ReaderPast } from './replay-folds';

type Db = NodePgDatabase<typeof schema>;

const ROWS_PAGE = 1_000;
const OWNED_PAGE = 500;
const KINDS: DiscoverCacheKind[] = [
  'match',
  'similar',
  'series',
  'titles',
  'opinion-sentiment',
  'goodreads-work',
  'goodreads-similar',
  'goodreads-lists',
  'goodreads-list',
];
const FEEL_DOMAINS = ['v1', 'vectors', 'candidates', 'threads', 'settings', LIBRARY_LISTS, LIBRARY_TITLES];

/**
 * The saved answers as they were when the script started, whatever their age, in memory. They stay text until asked for,
 * and every read gets its own copy, as from the database. Nothing can be saved.
 */
export class SavedAnswers implements DiscoverCache {
  private readonly texts = new Map<string, Map<string, string>>();
  private readonly sortedKeys = new Map<string, string[]>();

  add(kind: string, domain: string, key: string, payload: string): void {
    const id = `${kind}\n${domain}`;
    const rows = this.texts.get(id) ?? new Map<string, string>();
    this.texts.set(id, rows.set(key, payload));
    this.sortedKeys.delete(id);
  }

  /** Each entry, unpacked one at a time. */
  *entriesOf<T>(kind: DiscoverCacheKind, domain: string): Generator<[string, T]> {
    for (const [key, text] of this.texts.get(`${kind}\n${domain}`) ?? []) yield [key, JSON.parse(text) as T];
  }

  get<T>(kind: DiscoverCacheKind, domain: string, key: string): Promise<T | undefined> {
    const text = this.texts.get(`${kind}\n${domain}`)?.get(key);
    return Promise.resolve(text === undefined ? undefined : (JSON.parse(text) as T));
  }

  async getMany<T>(kind: DiscoverCacheKind, domain: string, keys: string[]): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    for (const key of keys) {
      const value = await this.get<T>(kind, domain, key);
      if (value !== undefined) found.set(key, value);
    }
    return found;
  }

  getManyEmptied<T>(kind: DiscoverCacheKind, domain: string, keys: string[]): Promise<Map<string, T>> {
    return this.getMany<T>(kind, domain, keys);
  }

  keysAfter(kind: DiscoverCacheKind, domain: string, after: string, limit: number): Promise<string[]> {
    const id = `${kind}\n${domain}`;
    const keys = this.sortedKeys.get(id) ?? [...(this.texts.get(id)?.keys() ?? [])].sort();
    this.sortedKeys.set(id, keys);
    const start = keys.findIndex((key) => key > after);
    return Promise.resolve(start < 0 ? [] : keys.slice(start, start + limit));
  }

  countKeys(kind: DiscoverCacheKind, domain: string): Promise<number> {
    return Promise.resolve(this.texts.get(`${kind}\n${domain}`)?.size ?? 0);
  }

  set(): Promise<void> {
    return Promise.resolve();
  }

  setMany(): Promise<void> {
    return Promise.resolve();
  }
}

/** Everything the builds read, taken in one read-only snapshot so that every way sees the same. */
export async function readSaved(db: Db, userId: number, now: Date) {
  return db.transaction((tx) => readAll(tx as unknown as Db, userId, now), { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export type SavedData = Awaited<ReturnType<typeof readSaved>>;

async function readAll(db: Db, userId: number, now: Date) {
  const plain = db as unknown as NodePgDatabase;
  const store = new DiscoverStoreRepository(plain);
  const config = await new ProviderConfigService(db).getConfig();
  const lists = new ListStoreRepository(
    plain,
    { getConfig: () => Promise.resolve(config) } as ProviderConfigService,
    new GuardianClient(discoverListsConfig()),
  );
  const awards = new AwardStoreRepository(db);
  const latest = await awards.latestCatalog();
  const history = await awards.historyCatalog();
  const reader: ReaderPast = {
    rows: await new DiscoverReadingRepository(db).readingRows(userId),
    liked: await store.likes(userId),
    dismissed: await store.dismissals(userId),
    requests: await requestsOf(db, userId, now),
  };
  return {
    reader,
    config,
    answers: await answersOf(plain),
    tastes: await new TasteStoreRepository(plain).find(userId),
    lists: {
      current: await lists.current(now),
      browse: await lists.browse(now),
      community: await savedCommunityLists(lists, store, now),
      web: await lists.webLists(new Date(now.getTime() - WEB_LIST_MAX_AGE_MS), WEB_LISTS_SHOWN),
      clubs: await lists.bookClubLists(now),
    },
    awards: { latest, identified: await awards.historyCatalog(undefined, true), mentions: indexAwardMentions([...latest, ...history]) },
    tiers: await tiersOf(db, userId),
    library: await libraryOf(db, userId),
  };
}

/** The repository also marks these requests as seen. Here that goes nowhere. */
function requestsOf(db: Db, userId: number, now: Date): Promise<ReaderPast['requests']> {
  const reads = new Proxy(db, {
    get: (target, name) =>
      name === 'update' ? () => ({ set: () => ({ where: () => Promise.resolve() }) }) : (Reflect.get(target, name, target) as unknown),
  });
  return new DiscoverLearningRepository(reads, undefined as never).requests(userId, now);
}

async function answersOf(db: NodePgDatabase): Promise<SavedAnswers> {
  const answers = new SavedAnswers();
  const cache = discoverProviderCache;
  const wanted = or(inArray(cache.kind, KINDS), and(eq(cache.kind, 'feel'), inArray(cache.domain, FEEL_DOMAINS)));
  for (let last: { kind: string; domain: string; key: string } | undefined; ;) {
    const page = await db
      .select({ kind: cache.kind, domain: cache.domain, key: cache.key, payload: cache.payload })
      .from(cache)
      .where(and(wanted, last && sql`(${cache.kind}, ${cache.domain}, ${cache.key}) > (${last.kind}, ${last.domain}, ${last.key})`))
      .orderBy(asc(cache.kind), asc(cache.domain), asc(cache.key))
      .limit(ROWS_PAGE);
    for (const { kind, domain, key, payload } of page) answers.add(kind, domain, key, payload);
    if (page.length < ROWS_PAGE) return answers;
    last = page.at(-1);
  }
}

/** The tier lists, and the library books by their authors: a series the reader owns is not suggested by them. */
async function tiersOf(db: Db, userId: number) {
  const store = new TierStoreRepository(db as unknown as NodePgDatabase);
  const record = await store.current();
  const data = record?.lists ? await store.snapshot(record.version) : undefined;
  const user = await new UserRepository(db, undefined as never).findByIdWithPermissions(userId);
  if (!data || !user) return null;
  const libraryIds = await librariesOf(db, user);
  const ownership = new DiscoverOwnershipRepository(db);
  const authors = [...new Set(data.series.flatMap((series) => tierWork(series).authors))];
  const owned = new Map<number, OwnershipCandidate>();
  for (let start = 0; start < authors.length; start += OWNED_PAGE) {
    const query = { title: '', audibleId: null, authors: authors.slice(start, start + OWNED_PAGE) };
    for (let after = 0; ;) {
      const page = await ownership.candidates([query], libraryIds, user.contentFilters, { after, size: OWNED_PAGE });
      for (const book of page) owned.set(book.bookId, book);
      if (page.length < OWNED_PAGE) break;
      after = page[page.length - 1].bookId;
    }
  }
  return {
    stats: tierStats(data),
    user,
    libraryIds,
    owned: [...owned.values()].sort((a, b) => a.bookId - b.bookId),
    hidden: await new ReaderStateRepository(db as unknown as NodePgDatabase).upstreamFilters(userId),
  };
}

/** Every book the reader may open, by name. */
async function libraryOf(db: Db, userId: number): Promise<LibraryVolume[]> {
  const user = await new UserRepository(db, undefined as never).findByIdWithPermissions(userId);
  const volumes: LibraryVolume[] = [];
  if (!user) return volumes;
  const access = { libraryIds: await librariesOf(db, user), contentFilters: user.contentFilters };
  for await (const page of new LibraryBooksRepository(db).pages(access)) volumes.push(...page);
  return volumes;
}

async function librariesOf(db: Db, user: RequestUser): Promise<number[]> {
  if (user.isSuperuser) return (await db.select({ id: libraries.id }).from(libraries)).map(({ id }) => id);
  const access = userLibraryAccess;
  return (await db.select({ id: access.libraryId }).from(access).where(eq(access.userId, user.id))).map(({ id }) => id);
}
