import type { DiscoverLane } from '@bookorbit/types';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DAY_MS } from '../discover.constants';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { ListStoreRepository, type StoredList } from '../lists/list-store.repository';
import type { AnchorWork } from '../pipeline/anchors';
import { stripBracketedParts, workKey, type WorkRef } from '../pipeline/work-identity';
import { WebListsService } from '../web/web-lists.service';
import type { RedditReadRun } from './reddit.client';
import { RedditThreadsService, type ThreadCollection, type ThreadSource } from './reddit-threads.service';
import type { ThreadBook } from './thread-books';

const PLAN = 'reddit-plan';
const SUBREDDIT_WEEK = 'reddit-sub';
// Where a "More like" row's saved list is noted; the name is older than the rows and kept so saved rows stay found.
const LIKE_ROW = 'reddit-trait';
const LIKE_TRY = 'reddit-like-try';
const PLAN_VERSION = 4;
/** A row with fewer books than this is not shown. */
export const REDDIT_ROW_MIN_BOOKS = 5;
const LIKE_ANCHORS = 20;
const LIKE_MAX_AGE_MS = 45 * DAY_MS;
const SUBREDDIT_REFRESH_MS = 7 * DAY_MS;
const SUBREDDIT_MAX_AGE_MS = 14 * DAY_MS;
/** A subreddit row needs up to fourteen requests before transport retries. */
const READS_PER_FILL = 30;
const SUBREDDIT_THREADS = 12;
/** A subreddit row reads threads until this many books agree, so enough are left once the reader's own books go. */
const SUBREDDIT_ENOUGH = 40;
const MAX_LOOKUPS = 25;
const SUBREDDIT_LOOKUPS = 50;
/** An entry naming a whole series stands for its first book. */
const SERIES_ENTRY = /^(.+?)\s+(?:series|trilogy|duology|saga|quartet|cycle|books)$/i;

/** The fixed subreddits a reader's lanes choose from. */
const SUBREDDITS: Record<string, { lanes: DiscoverLane[]; name: string }> = {
  litrpg: { lanes: ['litrpg'], name: 'litrpg' },
  progressionfantasy: { lanes: ['litrpg', 'fantasy'], name: 'ProgressionFantasy' },
  fantasy: { lanes: ['fantasy'], name: 'Fantasy' },
  printsf: { lanes: ['science_fiction'], name: 'printSF' },
};
const SUBREDDITS_PER_READER = 2;

interface PlannedAnchor {
  key: string;
  /** Shown in row titles and asked about, without edition notes. */
  title: string;
  /** As the reader's book has it: saved thread answers are keyed by it. */
  sourceTitle: string;
  authors: string[];
}

export interface RedditPlan {
  version: number;
  savedAt: number;
  like: PlannedAnchor[];
  /** The subreddits whose monthly requests this reader gets, from the build's lanes. */
  subreddits: string[];
}

interface SavedRow {
  savedAt: number;
  listId: string | null;
  /** The last try that spent Reddit reads without saving a row, so a failing subreddit is not read again at once. */
  triedAt?: number;
}

const ROW_RETRY_MS = 6 * 60 * 60 * 1000;
const LOOKUP_FAILED = Symbol('lookup failed');
/** Page opens start a fill at most this often; a build's plan always starts one. */
const FILL_GAP_MS = 10 * 60 * 1000;

export function likeListId(key: string): string {
  return `reddit:like:${key}`;
}

export function subredditListId(name: string): string {
  return `reddit:sub:${name.toLowerCase()}`;
}

/** The anchor key a "More like" Reddit list is for, or null for any other list. */
export function redditLikeKey(listId: string): string | null {
  return listId.startsWith('reddit:like:') ? listId.slice('reddit:like:'.length) : null;
}

/** Subreddits for the reader's strongest lanes, at most two. */
export function chooseSubreddits(weights: Partial<Record<DiscoverLane, number>>): string[] {
  const scored = Object.entries(SUBREDDITS)
    .map(([id, { lanes }]) => ({ id, weight: Math.max(0, ...lanes.map((lane) => weights[lane] ?? 0)) }))
    .filter(({ weight }) => weight > 0.15)
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  return scored.slice(0, SUBREDDITS_PER_READER).map(({ id }) => id);
}

/** Most readers, then most upvotes. One mention alone ranks below any book two threads name. */
export function rankThreadBooks(books: ThreadBook[]): ThreadBook[] {
  return [...books].sort(
    (a, b) => (b.evidence ?? b.threads) - (a.evidence ?? a.threads) || b.topScore - a.topScore || a.title.localeCompare(b.title),
  );
}

function line(sources: ThreadSource[], fallback: string): string {
  const subs = [...new Set(sources.map(({ subreddit }) => subreddit))];
  const where = subs.length === 1 ? `r/${subs[0]}` : fallback;
  const count = sources.length;
  return count ? `${where} · ${count} ${count === 1 ? 'thread' : 'threads'}` : where;
}

function threadUrl(sources: ThreadSource[]): string {
  const top = [...sources].sort((a, b) => b.score - a.score)[0];
  return top ? `https://www.reddit.com/r/${top.subreddit}/comments/${top.id}/` : 'https://www.reddit.com/';
}

/** A boxed set, omnibus or comic adaptation: not the book a reader starts with. */
const COLLECTION = /\b(?:trilogy|duology|omnibus|box(?:ed)? set|collection|complete series|books?\s+\d+\s*(?:-|to|&|and)\s*\d+)\b/i;
const ADAPTATION = /\b(?:comics?|graphic novels?|manga)\b/i;

export function isCollection(book: { title: string; seriesName?: string | null }): boolean {
  return COLLECTION.test(book.title) || ADAPTATION.test(book.title) || ADAPTATION.test(book.seriesName ?? '');
}

/** Keeps the first entry of each series: "The First Law" and "The First Law trilogy" are one pick. */
export function oncePerSeries<T extends { book: { title: string; seriesName?: string | null } }>(entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.filter(({ book }) => {
    const key = stripBracketedParts(book.seriesName ?? book.title)
      .toLowerCase()
      .replace(/^(the|a|an)\s+/, '')
      .replace(/\s+(series|trilogy|saga)$/, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A saved row with the same rules a new one gets, so rows saved before a rule changed still follow it. */
function cleaned(list: StoredList): StoredList {
  const kept = oncePerSeries(list.books.map((book, index) => ({ book, detail: list.details[index] })).filter(({ book }) => !isCollection(book)));
  return kept.length === list.books.length ? list : { ...list, books: kept.map(({ book }) => book), details: kept.map(({ detail }) => detail) };
}

function planned(work: WorkRef): PlannedAnchor {
  return { key: workKey(work), title: stripBracketedParts(work.title), sourceTitle: work.title, authors: work.authors };
}

@Injectable()
export class RedditRowsService {
  private readonly logger = new Logger(RedditRowsService.name);
  private filling?: Promise<void>;
  private filledAt = 0;

  constructor(
    private readonly cache: DiscoverStoreRepository,
    private readonly threads: RedditThreadsService,
    @Inject(WebListsService) private readonly web: Pick<WebListsService, 'resolve'>,
    @Inject(ListStoreRepository) private readonly lists: Pick<ListStoreRepository, 'saveWebList' | 'redditLists'>,
  ) {}

  /** Records which Reddit rows this reader gets, from the build's anchors and lanes, and fills missing ones in the background. */
  async plan(userId: number, anchors: AnchorWork[], weights: Partial<Record<DiscoverLane, number>>): Promise<void> {
    if (!this.threads.clubsEnabled) return;
    const liked = anchors.filter(({ weight }) => weight > 0).sort((a, b) => Number(b.readingNow) - Number(a.readingNow) || b.weight - a.weight);
    const plan: RedditPlan = {
      version: PLAN_VERSION,
      savedAt: Date.now(),
      like: liked.slice(0, LIKE_ANCHORS).map(planned),
      subreddits: chooseSubreddits(weights),
    };
    await this.cache.set('feel', PLAN, String(userId), plan);
    this.startFill(plan);
  }

  /** The reader's Reddit lists that are saved and young enough to show. */
  async listsFor(userId: number, now: Date): Promise<StoredList[]> {
    const plan = await this.cache.get<RedditPlan>('feel', PLAN, String(userId)).catch(() => undefined);
    if (plan?.version !== PLAN_VERSION) return [];
    if (now.getTime() - this.filledAt >= FILL_GAP_MS) this.startFill(plan);
    const personal = plan.like.map(({ key }) => likeListId(key));
    const subs = plan.subreddits.map((id) => subredditListId(SUBREDDITS[id]?.name ?? id));
    const [mine, community] = await Promise.all([
      this.lists.redditLists(personal, new Date(now.getTime() - LIKE_MAX_AGE_MS)),
      this.lists.redditLists(subs, new Date(now.getTime() - SUBREDDIT_MAX_AGE_MS)),
    ]);
    return [...mine, ...community].map(cleaned).filter(({ books }) => books.length >= REDDIT_ROW_MIN_BOOKS);
  }

  private startFill(plan: RedditPlan): void {
    this.filling ??= this.fill(plan)
      .catch((error: unknown) => {
        const errorClass = error instanceof Error ? error.name : 'UnknownError';
        const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
        this.logger.warn(`[discover.reddit_rows] [fail] errorClass=${errorClass} error="${detail}" - could not fill Reddit rows`);
      })
      .finally(() => {
        this.filling = undefined;
        this.filledAt = Date.now();
      });
  }

  private async fill(plan: RedditPlan): Promise<void> {
    const startedAt = Date.now();
    const run: RedditReadRun = { remaining: READS_PER_FILL, rateLimited: false };
    const outcome = { like: 0, subreddit: 0 };
    outcome.like = await this.guarded('like', () => this.fillLike(plan.like));
    for (const id of plan.subreddits) outcome.subreddit += await this.guarded(`sub:${id}`, () => this.fillSubreddit(id, run, new Date()));
    const spent = READS_PER_FILL - run.remaining;
    if (spent || outcome.like || outcome.subreddit) {
      this.logger.log(
        `[discover.reddit_rows] [end] durationMs=${Date.now() - startedAt} reads=${spent} like=${outcome.like} subreddit=${outcome.subreddit} - filled Reddit rows`,
      );
    }
  }

  /** One row failing leaves the others to fill; it is tried again on the next fill. */
  private async guarded(row: string, fill: () => Promise<number>): Promise<number> {
    try {
      return await fill();
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(`[discover.reddit_rows] [fail] row=${row} errorClass=${errorClass} error="${detail}" - could not fill a Reddit row`);
      return 0;
    }
  }

  /** "More like" rows from the threads already read for each anchor: no Reddit reads, only book lookups. */
  private async fillLike(anchors: PlannedAnchor[]): Promise<number> {
    if (!anchors.length) return 0;
    const saved = await this.threads.savedForAnchors(
      anchors.map(({ sourceTitle, authors }) => ({ title: sourceTitle, authors, priority: 'favourite' })),
    );
    const keys = anchors.map(({ key }) => `like:${key}`);
    const [done, tries] = await Promise.all([
      this.cache.getMany<SavedRow>('feel', LIKE_ROW, keys),
      this.cache.getMany<{ triedAt: number }>('feel', LIKE_TRY, keys),
    ]);
    let built = 0;
    for (const anchor of anchors) {
      const found = saved.get(anchor.key);
      if (!found || found.books.length < REDDIT_ROW_MIN_BOOKS) continue;
      const key = `like:${anchor.key}`;
      if ((done.get(key)?.savedAt ?? 0) >= found.savedAt) continue;
      const triedAt = tries.get(key)?.triedAt;
      if (triedAt !== undefined && Date.now() - triedAt < ROW_RETRY_MS) continue;
      const listId = await this.save(
        likeListId(anchor.key),
        `More like ${anchor.title}`,
        { books: found.books, sources: found.sources },
        'Reddit',
        anchor.title,
      );
      if (listId === LOOKUP_FAILED) {
        await this.cache.set('feel', LIKE_TRY, key, { triedAt: Date.now() });
        continue;
      }
      await this.cache.set('feel', LIKE_ROW, key, { savedAt: found.savedAt, listId } satisfies SavedRow);
      if (listId) built += 1;
    }
    return built;
  }

  private async fillSubreddit(id: string, run: RedditReadRun, now: Date): Promise<number> {
    const subreddit = SUBREDDITS[id];
    if (!subreddit) return 0;
    const done = await this.cache.get<SavedRow>('feel', SUBREDDIT_WEEK, id);
    if (done && now.getTime() - done.savedAt < SUBREDDIT_REFRESH_MS) return 0;
    if (done?.triedAt !== undefined && now.getTime() - done.triedAt < ROW_RETRY_MS) return 0;
    const since = now.getTime() - 31 * DAY_MS;
    const before = run.remaining;
    // Reads spent on a try that saved nothing are noted, keeping the last saved row, so the next opens do not repeat them.
    const noteTry = () =>
      run.remaining < before
        ? this.cache.set('feel', SUBREDDIT_WEEK, id, {
            savedAt: done?.savedAt ?? 0,
            listId: done?.listId ?? null,
            triedAt: now.getTime(),
          } satisfies SavedRow)
        : Promise.resolve();
    let listId: string | null | typeof LOOKUP_FAILED;
    try {
      const collected = await this.threads.collect(run, {
        subreddit: subreddit.name,
        topic: `books for readers of r/${subreddit.name}`,
        threads: SUBREDDIT_THREADS,
        enough: SUBREDDIT_ENOUGH,
        keep: ({ createdAt }) => createdAt >= since,
      });
      if (!collected) {
        await noteTry();
        return 0;
      }
      listId = await this.save(
        subredditListId(subreddit.name),
        `From r/${subreddit.name}`,
        collected,
        `r/${subreddit.name}`,
        null,
        SUBREDDIT_LOOKUPS,
      );
      if (listId === LOOKUP_FAILED) {
        await noteTry();
        return 0;
      }
    } catch (error) {
      await noteTry();
      throw error;
    }
    await this.cache.set('feel', SUBREDDIT_WEEK, id, { savedAt: now.getTime(), listId } satisfies SavedRow);
    return listId ? 1 : 0;
  }

  /** Looks the books up and saves the list when enough are real books with covers. */
  private async save(
    listId: string,
    title: string,
    collected: ThreadCollection,
    fallback: string,
    exclude: string | null,
    lookups = MAX_LOOKUPS,
  ): Promise<string | null | typeof LOOKUP_FAILED> {
    const ranked = rankThreadBooks(collected.books)
      .filter(({ title: bookTitle }) => !exclude || bookTitle.toLowerCase() !== exclude.toLowerCase())
      .slice(0, lookups);
    const outcome = (resolved: number, covered: number) =>
      this.logger.log(
        `[discover.reddit_row] [end] listId=${listId} threads=${collected.sources.length} agreed=${collected.books.length} resolved=${resolved} covered=${covered} - Reddit row checked`,
      );
    if (ranked.length < REDDIT_ROW_MIN_BOOKS) {
      outcome(0, 0);
      return null;
    }
    const { books, details, failures } = await this.web.resolve(
      ranked.map(({ title: bookTitle, author }) => {
        const series = SERIES_ENTRY.exec(bookTitle)?.[1] ?? null;
        return { title: series ?? bookTitle, author, series };
      }),
    );
    // A boxed set stands for its series: look its first book up instead.
    const boxed = books.flatMap((book) => (COLLECTION.test(book.title) && book.seriesName ? [book] : []));
    const firsts = boxed.length
      ? await this.web.resolve(boxed.map(({ seriesName, authors }) => ({ title: seriesName!, author: authors[0] ?? null, series: seriesName! })))
      : { books: [], details: [], failures: 0 };
    const covered = oncePerSeries(
      [
        ...books.map((book, index) => ({ book, detail: details[index] })),
        ...firsts.books.map((book, index) => ({ book, detail: firsts.details[index] })),
      ].filter(({ book, detail }) => detail?.coverUrl && !isCollection(book)),
    );
    outcome(books.length, covered.length);
    if (covered.length < REDDIT_ROW_MIN_BOOKS) return failures + firsts.failures > 0 ? LOOKUP_FAILED : null;
    const now = new Date();
    const list: StoredList = {
      listId,
      source: 'web',
      title: `${line(collected.sources, fallback)}: ${title}`,
      lane: null,
      year: null,
      // Dated by when its threads were read, so the card can say how fresh it is.
      publishedAt: now.toISOString(),
      url: threadUrl(collected.sources),
      books: covered.map(({ book }) => book),
      details: covered.map(({ detail }) => detail),
      refreshedAt: now,
    };
    await this.lists.saveWebList(list, new Date(now.getTime() + SUBREDDIT_REFRESH_MS));
    return listId;
  }
}
