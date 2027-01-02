import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import { CandidateFillService, queuedBook } from '../candidates/candidate-fill.service';
import { CandidateTitles, type TitledCandidate } from '../candidates/candidate-titles.service';
import { LibraryListsService } from '../candidates/library-lists.service';
import { CriticPagesService } from '../critics/critic-pages.service';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { MyReviewsService } from '../my-reviews/my-reviews.service';
import { workKey } from '../pipeline/work-identity';
import { GoodreadsReviewsService } from '../providers/goodreads-reviews.service';
import { RedditBookReviewsService } from '../threads/reddit-book-reviews.service';
import { FeelService } from './feel.service';

const MINUTE_MS = 60_000;
const TURN_LEASE_MS = 10 * MINUTE_MS;
const TURN_GAP_MS = 50_000;
const TURN_BUDGET_MS = 45_000;
/** Candidates one look through them queues for the reader's answers: about an hour of calls. */
export const ANSWERS_PER_LOOK = 300;
/** While books are due for more, every fifth turn goes to Hardcover reviews that are still to be fetched. */
const REVIEWS_TURN = 5;
/** With no candidate left to ask about, they are looked through again this often. */
const ANSWERS_LOOK_GAP_MS = 60 * MINUTE_MS;

/** Fills feel profiles for queued books, one after another for most of each minute: Hardcover moods, and the AI's read within the server's daily cap. */
@Injectable()
export class FeelWarmService {
  private readonly logger = new Logger(FeelWarmService.name);
  private running = false;
  private nextLookAt = 0;
  private turns = 0;

  constructor(
    private readonly feel: FeelService,
    private readonly cache: DiscoverStoreRepository,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
    @Optional() @Inject(GoodreadsReviewsService) private readonly goodreadsReviews?: Pick<GoodreadsReviewsService, 'resume'>,
    @Optional() @Inject(CriticPagesService) private readonly criticPages?: Pick<CriticPagesService, 'resume'>,
    @Optional() @Inject(CandidateFillService) private readonly candidates?: Pick<CandidateFillService, 'resume'>,
    @Optional() @Inject(CandidateTitles) private readonly titles?: Pick<CandidateTitles, 'catalog' | 'saved' | 'pages'>,
    @Optional() @Inject(LibraryListsService) private readonly library?: Pick<LibraryListsService, 'wanted' | 'worthARecord'>,
    @Optional() @Inject(MyReviewsService) private readonly myReviews?: Pick<MyReviewsService, 'read'>,
    @Optional() @Inject(RedditBookReviewsService) private readonly redditReviews?: Pick<RedditBookReviewsService, 'resume' | 'fillOwn'>,
  ) {}

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test') return;
    this.redditReviews?.resume(true);
    void this.redditReviews?.fillOwn();
    this.resumeReviews();
    this.candidates?.resume();
    const reviewsStartedAt = Date.now();
    void this.myReviews?.read().catch(() => {
      this.logFailure('operation=read_private_reviews', reviewsStartedAt, new Error('Private review wake failed'), 'Could not read private reviews');
    });
    if (this.running) return;
    this.running = true;
    const now = Date.now();
    const until = new Date(now + TURN_LEASE_MS);
    try {
      if (!(await this.cache.claimLease('feel', 'lease', 'turn', new Date(now), until))) return;
      try {
        await this.warmTurn(now);
      } finally {
        await this.cache.releaseLease('feel', 'lease', 'turn', until, new Date(now + TURN_GAP_MS));
      }
    } catch (error) {
      this.logFailure('operation=turn', now, error, 'Could not take or end the feel warm-up turn');
    } finally {
      this.running = false;
    }
  }

  private resumeReviews(): void {
    const startedAt = Date.now();
    try {
      this.goodreadsReviews?.resume(async (book) => {
        await this.feel.queue([{ ...book, own: true }], { behindOwn: true });
      });
    } catch (error) {
      this.logFailure('operation=resume_reviews', startedAt, error, 'Could not resume the Goodreads reviews fill');
    }
    try {
      this.criticPages?.resume(async (book) => {
        await this.feel.queue([book]);
      });
    } catch (error) {
      this.logFailure('operation=resume_reviews', startedAt, error, 'Could not resume the critic reviews fill');
    }
  }

  async warmNext(): Promise<'hardcover' | 'ai' | 'none' | null> {
    const reviewsFirst = ++this.turns % REVIEWS_TURN === 0;
    let fetched = reviewsFirst ? await this.fetchDueReviews() : undefined;
    if (fetched !== undefined) return fetched;
    const next = await this.feel.next();
    if (!next) {
      if (!reviewsFirst) fetched = await this.fetchDueReviews();
      return fetched === undefined ? this.answerNext() : fetched;
    }
    const { book, saved } = next;
    const key = workKey(book);
    const startedAt = Date.now();
    try {
      const result = await this.feel.fill(book, true, saved);
      this.logger.debug(
        `[discover.feel_warm] [end] workKey=${key} durationMs=${Date.now() - startedAt} hardcover=${result.hardcoverAsked} ai=${result.aiCalled} aiPending=${result.aiPending ?? 'none'} profiled=${result.profile !== null} - Feel profile filled`,
      );
      return result.aiCalled ? 'ai' : 'hardcover';
    } catch (error) {
      this.logFailure(`workKey=${key} operation=fill`, startedAt, error, 'Could not fill a feel profile');
      return null;
    }
  }

  /** Asks for the reviews of one waiting book: undefined when none is due, null, which ends the turn, when they cannot be read. */
  private async fetchDueReviews(): Promise<'hardcover' | null | undefined> {
    const startedAt = Date.now();
    try {
      return (await this.feel.fillNextReviews()) ? 'hardcover' : undefined;
    } catch (error) {
      this.logFailure('operation=reviews', startedAt, error, 'Could not read the books that wait for Hardcover reviews');
      return null;
    }
  }

  /** Once no book is due for more, asks the reader's questions of one whose record lacks the answers. */
  private async answerNext(): Promise<'ai' | 'none' | null> {
    const book = (await this.feel.nextUnanswered()) ?? ((await this.queueCandidates()) ? await this.feel.nextUnanswered() : null);
    if (!book) return null;
    const key = workKey(book);
    const startedAt = Date.now();
    try {
      const asked = await this.feel.fillAnswers(book);
      this.logger.debug(
        `[discover.feel_warm] [end] workKey=${key} operation=answers durationMs=${Date.now() - startedAt} ai=${asked} - Reader's answers filled`,
      );
      return asked ? 'ai' : 'none';
    } catch (error) {
      this.logFailure(`workKey=${key} operation=answers`, startedAt, error, "Could not fill a book's answers");
      return null;
    }
  }

  /** Queues the best backed candidates whose record lacks the answers. Readers' own books are queued by their builds. */
  private async queueCandidates(): Promise<boolean> {
    const startedAt = Date.now();
    if (!this.titles || startedAt < this.nextLookAt || !(await this.feel.matching()) || !(await this.feel.aiReady())) return false;
    this.nextLookAt = startedAt + ANSWERS_LOOK_GAP_MS;
    let queued = 0;
    try {
      for await (const page of this.candidatePages(this.titles, new Date(startedAt))) {
        queued += await this.feel.queueAnswers(page.map(queuedBook));
        if (queued < ANSWERS_PER_LOOK) continue;
        this.nextLookAt = 0;
        break;
      }
    } catch (error) {
      this.logFailure('operation=queue_answers', startedAt, error, 'Could not look for candidates without answers');
    }
    return queued > 0;
  }

  /** In the order they were given their records. */
  private async *candidatePages(titles: NonNullable<typeof this.titles>, now: Date): AsyncGenerator<Pick<TitledCandidate, 'work' | 'title'>[]> {
    if (this.library) yield* this.library.worthARecord(await this.library.wanted(now));
    const candidates = await titles.catalog(now);
    yield* titles.pages(candidates, await titles.saved(candidates));
  }

  private async warmTurn(startedAt: number): Promise<void> {
    let filled = 0;
    let ai = 0;
    do {
      const result = await this.warmNext();
      if (result === null) break;
      filled += 1;
      if (result === 'ai') ai += 1;
    } while (Date.now() - startedAt < TURN_BUDGET_MS && (await this.feel.matching()));
    if (filled === 0) return;
    this.logger.debug(
      `[discover.feel_warm] [end] operation=turn durationMs=${Date.now() - startedAt} filled=${filled} ai=${ai} - Feel warm-up turn ended`,
    );
  }

  private logFailure(fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[discover.feel_warm] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`,
    );
  }
}
