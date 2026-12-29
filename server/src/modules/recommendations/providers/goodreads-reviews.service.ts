import { Logger } from '@nestjs/common';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DAY_MS } from '../discover.constants';
import type { DiscoverStoreRepository } from '../discover-store.repository';
import type { DiscoverCache } from '../discover-cache';
import { utcDay } from '../feel/feel-ai.service';
import type { QueuedFeelBook } from '../feel/feel.service';
import { WaitingBooks } from '../feel/waiting-books';
import { DiscoverSourceError } from './discover-source';
import { bookPagesPresent, saveBookPage, savedBookPages, type GoodreadsBookPage } from './goodreads-book-page';
import { GoodreadsPageError, type GoodreadsSimilarClient } from './goodreads-similar.client';

/** Of the 150 requests a day Discover may send Goodreads; the rest are for similar books and lists. */
export const GOODREADS_REVIEW_PAGES_PER_DAY = 100;
const DAILY = 'goodreads-pages';
const FAILED = 'goodreads-page-failed';
const WAITING = 'goodreads-waiting';
const BOOK_ID = /^\d{1,12}$/;
const HOUR_MS = 60 * 60 * 1000;
/** The page is gone or about another book, so asking again soon gives the same. */
const GONE_SKIP_MS = 30 * DAY_MS;
const FAILED_SKIP_MS = DAY_MS;
/** This many in a row say the layout changed, not that a page is odd. */
const UNREADABLE_IN_A_ROW = 3;

type OnSaved = (book: QueuedFeelBook) => Promise<void>;
type Stop = 'no' | 'off' | 'cap' | 'unreadable';

interface FailedPage {
  failedAt: number;
  until: number;
}

interface Fill {
  onSaved: OnSaved;
  books: Set<string>;
  /** Books that need not wait any longer. */
  done: Set<string>;
  /** When the first book under a one-day mark may be asked for again. */
  lapsesAt: number;
  /** Unreadable pages in a row. */
  unreadable: number;
  /** Set when today's pages are over: the start of the next UTC day. */
  restUntil: number;
  downloaded: number;
  withReviews: number;
  skipped: number;
  notQueued: number;
}

/** Goodreads readers' reviews and genres of readers' own books, one download per book. */
export class GoodreadsReviewsService {
  private readonly logger = new Logger(GoodreadsReviewsService.name);
  private readonly waiting: WaitingBooks;
  private filling = false;
  /** Set when books join the list, so a running fill reads it again before it ends. */
  private added = false;
  /** No fill before this, whoever asks: Goodreads stopped the last one. */
  private restUntil = 0;
  /** When the list has something to do; 0 at start, so a restart reads it. */
  private waitUntil = 0;

  constructor(
    private readonly cache: DiscoverCache & Pick<DiscoverStoreRepository, 'getManyEmptied'>,
    private readonly client: Pick<GoodreadsSimilarClient, 'bookPage'>,
    private readonly enabled: () => Promise<boolean>,
  ) {
    this.waiting = new WaitingBooks(cache, WAITING, ({ goodreadsId }) => goodreadsId);
  }

  saved(bookIds: string[]): Promise<Map<string, Pick<GoodreadsBookPage, 'genres' | 'reviews'>>> {
    return savedBookPages(this.cache, bookIds);
  }

  /**
   * Adds the books without a page to the waiting list, in the order given, and starts a background fill of that list; a
   * running fill takes them too. `onSaved` runs after each page with reviews. Never throws.
   */
  warm(books: QueuedFeelBook[], onSaved: OnSaved): void {
    const wanted = books.filter(({ goodreadsId }) => goodreadsId && BOOK_ID.test(goodreadsId));
    if (wanted.length) void this.enqueue(wanted, onSaved);
  }

  /** Goes on with the waiting list when a fill is due. Cheap when none is; never throws. */
  resume(onSaved: OnSaved): void {
    if (this.filling || Date.now() < Math.max(this.restUntil, this.waitUntil)) return;
    this.filling = true;
    void this.fill(onSaved);
  }

  private async enqueue(books: QueuedFeelBook[], onSaved: OnSaved): Promise<void> {
    const startedAt = Date.now();
    try {
      const ids = [...new Set(books.map(({ goodreadsId }) => goodreadsId!))];
      const present = await bookPagesPresent(this.cache, ids);
      const failed = await this.failedPages(ids);
      const lacking = books.filter(({ goodreadsId }) => {
        const mark = failed.get(goodreadsId!);
        return !present.has(goodreadsId!) && !(mark && mark.until > startedAt && isGone(mark));
      });
      if (!lacking.length) return;
      await this.waiting.add(lacking);
    } catch (error) {
      this.logger.warn(
        `[discover.goodreads_waiting] [fail] books=${books.length} durationMs=${Date.now() - startedAt} errorClass=${errorClass(error)} error="store failed" - could not add books to the Goodreads waiting list`,
      );
      return;
    }
    this.added = true;
    this.waitUntil = 0;
    this.resume(onSaved);
  }

  private async fill(onSaved: OnSaved): Promise<void> {
    const startedAt = Date.now();
    const fill: Fill = {
      onSaved,
      books: new Set(),
      done: new Set(),
      lapsesAt: Infinity,
      unreadable: 0,
      restUntil: 0,
      downloaded: 0,
      withReviews: 0,
      skipped: 0,
      notQueued: 0,
    };
    let stop: Stop = 'no';
    let failure: { error: unknown } | undefined;
    try {
      do {
        this.added = false;
        stop = await this.fillWaiting(fill);
        await this.waiting.remove(fill.done);
      } while (stop === 'no' && this.added);
    } catch (error) {
      failure = { error };
      await this.waiting.remove(fill.done).catch(() => undefined);
    }

    // From here to the end nothing waits, so no book can join the list unseen.
    const now = Date.now();
    if (failure || stop === 'off') this.restUntil = now + HOUR_MS;
    else if (stop !== 'no') this.restUntil = fill.restUntil;
    this.waitUntil = failure || stop !== 'no' ? 0 : fill.lapsesAt;
    this.filling = false;
    this.logEnd(fill, startedAt, stop, failure);
  }

  private async fillWaiting(fill: Fill): Promise<Stop> {
    const waiting = await this.waiting.list();
    if (!waiting.length) return 'no';
    if (!fill.books.size) this.logger.debug(`[discover.goodreads_reviews] [start] books=${waiting.length} - Goodreads reviews fill started`);
    for (const { goodreadsId } of waiting) fill.books.add(goodreadsId!);
    const failed = await this.failedPages(waiting.map(({ goodreadsId }) => goodreadsId!));
    // Pages that failed before go last, or three that can never be read would end each day before the others' turn.
    const hasFailed = ({ goodreadsId }: QueuedFeelBook) => failed.has(goodreadsId!);
    const books = [...waiting.filter((book) => !hasFailed(book)), ...waiting.filter(hasFailed)];
    fill.lapsesAt = Infinity;

    for (const book of books) {
      const id = book.goodreadsId!;
      if (fill.done.has(id)) continue;
      // Asked for each book in turn: the similar-books job may have saved this page while the book waited.
      const found = (await this.saved([id])).get(id);
      if (found) {
        fill.done.add(id);
        if (found.reviews.length) await this.tell(fill, book);
        continue;
      }
      const mark = failed.get(id);
      if (mark && mark.until > Date.now()) {
        skip(fill, id, mark);
        continue;
      }
      if (!(await this.enabled())) return 'off';
      const now = Date.now();
      if (!(await this.charge(now))) {
        fill.restUntil = nextUtcDay(now);
        return 'cap';
      }
      if (!(await this.download(fill, id, book))) {
        await this.giveBack(now);
        return 'off';
      }
      if (fill.unreadable === UNREADABLE_IN_A_ROW) {
        fill.restUntil = nextUtcDay(Date.now());
        return 'unreadable';
      }
    }
    return 'no';
  }

  /** False when no request was sent, as Goodreads takes none now. */
  private async download(fill: Fill, id: string, book: QueuedFeelBook): Promise<boolean> {
    let page: GoodreadsBookPage;
    try {
      page = await this.client.bookPage(id);
    } catch (error) {
      if (!(error instanceof DiscoverSourceError)) throw error;
      const reason = error instanceof GoodreadsPageError ? error.reason : undefined;
      if (reason === 'not sent') return false;
      fill.unreadable = 0;
      if (reason || error.scope === 'lookup') await this.markFailed(fill, id, reason === 'gone');
      // A page that did not come may also mean Goodreads is out of reach, so the other books wait an hour.
      if (error.scope === 'source') throw error;
      return true;
    }
    await saveBookPage(this.cache, id, page);
    fill.unreadable = page.problem === 'unreadable' ? fill.unreadable + 1 : 0;
    if (page.problem) {
      await this.markFailed(fill, id, page.problem === 'other book');
      return true;
    }
    fill.done.add(id);
    fill.downloaded++;
    if (page.reviews.length) {
      fill.withReviews++;
      await this.tell(fill, book);
    }
    return true;
  }

  private async tell(fill: Fill, book: QueuedFeelBook): Promise<void> {
    try {
      await fill.onSaved(book);
    } catch {
      fill.notQueued++;
    }
  }

  private failedPages(ids: string[]): Promise<Map<string, FailedPage>> {
    return this.cache.getMany<FailedPage>('feel', FAILED, ids);
  }

  private async markFailed(fill: Fill, id: string, gone: boolean): Promise<void> {
    const failedAt = Date.now();
    const mark: FailedPage = { failedAt, until: failedAt + (gone ? GONE_SKIP_MS : FAILED_SKIP_MS) };
    await this.cache.set('feel', FAILED, id, mark);
    fill.skipped++;
    skip(fill, id, mark);
  }

  /** Takes one of today's pages before asking for it. False once they are spent. */
  private async charge(now: number): Promise<boolean> {
    const day = utcDay(now);
    const asked = await this.asked(day);
    if (asked >= GOODREADS_REVIEW_PAGES_PER_DAY) return false;
    await this.cache.set('feel', DAILY, day, { asked: asked + 1 });
    return true;
  }

  private async giveBack(now: number): Promise<void> {
    const day = utcDay(now);
    await this.cache.set('feel', DAILY, day, { asked: Math.max(0, (await this.asked(day)) - 1) });
  }

  private async asked(day: string): Promise<number> {
    return (await this.cache.get<{ asked: number }>('feel', DAILY, day))?.asked ?? 0;
  }

  private logEnd(fill: Fill, startedAt: number, stop: Stop, failure: { error: unknown } | undefined): void {
    if (!failure && !fill.books.size) return;
    const outcome = `books=${fill.books.size} durationMs=${Date.now() - startedAt} downloaded=${fill.downloaded} withReviews=${fill.withReviews} skipped=${fill.skipped} notQueued=${fill.notQueued}`;
    if (!failure && stop !== 'unreadable') {
      this.logger.debug(`[discover.goodreads_reviews] [end] ${outcome} stopped=${stop} - Goodreads reviews fill ended`);
      return;
    }
    const error = failure?.error;
    const name = failure ? errorClass(error) : 'UnreadablePages';
    // A database error's message can repeat the review text.
    const detail = !failure
      ? 'three unreadable pages in a row'
      : error instanceof DiscoverSourceError
        ? sanitizeLogValue(error.message)
        : 'fill failed';
    this.logger.warn(`[discover.goodreads_reviews] [fail] ${outcome} errorClass=${name} error="${detail}" - Goodreads reviews fill stopped early`);
  }
}

function nextUtcDay(now: number): number {
  return (Math.floor(now / DAY_MS) + 1) * DAY_MS;
}

function isGone({ failedAt, until }: FailedPage): boolean {
  return until - failedAt > FAILED_SKIP_MS;
}

/** A page that is gone leaves the list; one that may come back stays until its mark lapses. */
function skip(fill: Fill, id: string, mark: FailedPage): void {
  if (isGone(mark)) fill.done.add(id);
  else fill.lapsesAt = Math.min(fill.lapsesAt, mark.until);
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}
