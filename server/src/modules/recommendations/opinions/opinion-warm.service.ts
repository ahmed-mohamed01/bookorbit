import type { DiscoverSectionKind } from '@bookorbit/types';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import { AwardMentionsService } from '../awards/award-mentions.service';
import { highlyRecommended } from '../browse/highly-recommended';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { GuardianClient } from '../lists/guardian.client';
import { ListStoreRepository } from '../lists/list-store.repository';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { DiscoverOpinionsService, opinionBook, opinionKey } from './discover-opinions.service';
import { OpinionWarmRepository } from './opinion-warm.repository';
import type { OpinionBook } from './opinion-sources';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How often the list of books to warm is worked out again from saved pages and Highly recommended. */
const PLAN_MS = 60 * MINUTE_MS;
/** Only readers who opened Discover this recently have their pages warmed. */
const ACTIVE_MS = 30 * DAY_MS;
const MAX_PAGES = 500;
const MAX_PLANNED = 2_000;
/** A book tried and still not done waits this long before the next try. */
const RETRY_MS = DAY_MS;
/** How long one process may hold the warm-up's turn before another may take it, in case it stopped mid-book. */
const TURN_LEASE_MS = 10 * MINUTE_MS;
/** After a turn the next one waits this long, so two processes ticking in the same minute warm one book between them. */
const TURN_GAP_MS = 50_000;
/** Guardian searches the warm-up may make a day, of the key's 500: own-book fetches may take 300, and 50 are left for readers and lists. */
export const WARM_GUARDIAN_DAILY_CAP = 150;
/** AI summaries the warm-up may write a day across the server, charged to the server rather than any reader. */
export const WARM_SUMMARY_DAILY_CAP = 100;
const PERSONAL_KINDS = new Set<DiscoverSectionKind>(['for_you', 'because_you_read', 'genre']);

interface WarmTask {
  key: string;
  book: OpinionBook;
  sources: boolean;
  summary: boolean;
}

interface DailyCount {
  guardian: number;
  summaries: number;
}

/** Highly recommended books across the server: every qualifying work, not filtered for any reader. */
export type HighlyRecommendedLister = () => Promise<BuiltItem[]>;

/**
 * Fetches book opinions ahead of readers, one book a minute: sources for the books on readers' saved Discover pages
 * (personal rows first, then list and award rows), AI summaries for Highly recommended books, and new summaries for
 * those saved before critic tones (Highly recommended first), within daily caps.
 */
@Injectable()
export class OpinionWarmService {
  private readonly logger = new Logger(OpinionWarmService.name);
  private running = false;
  private tasks: WarmTask[] = [];
  private plannedAt = 0;
  private readonly tried = new Map<string, number>();
  private readonly highly: HighlyRecommendedLister;

  constructor(
    private readonly opinions: DiscoverOpinionsService,
    private readonly pages: OpinionWarmRepository,
    private readonly cache: DiscoverStoreRepository,
    private readonly guardian: GuardianClient,
    lists: ListStoreRepository,
    mentions: AwardMentionsService,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
  ) {
    this.highly = async () => highlyRecommended(await lists.browse(new Date()), await mentions.lookup()).items;
  }

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test' || this.running) return;
    this.running = true;
    const now = Date.now();
    const until = new Date(now + TURN_LEASE_MS);
    try {
      // The plan, the tried books and the daily count read-then-write all assume one process warms at a time.
      if (!(await this.cache.claimLease('opinion-warm', 'lease', 'turn', new Date(now), until))) return;
      try {
        await this.warmNext(now);
      } finally {
        await this.cache.releaseLease('opinion-warm', 'lease', 'turn', until, new Date(now + TURN_GAP_MS));
      }
    } catch (error) {
      this.logFailure('operation=turn', now, error, 'Could not take or end the warm-up turn');
    } finally {
      this.running = false;
    }
  }

  /** Warms the next book that fits today's caps. Returns what was done, or null when nothing was due or allowed. */
  async warmNext(now: number): Promise<'sources' | 'summary' | null> {
    // An empty plan stays empty until the next one, or each minute would read every saved page again for nothing.
    if (now - this.plannedAt >= PLAN_MS) await this.plan(now);
    const day = new Date(now).toISOString().slice(0, 10);
    const count = await this.readCount(day);
    const guardianLeft = !this.guardian.enabled || count.guardian < WARM_GUARDIAN_DAILY_CAP;
    const summaryLeft = count.summaries < WARM_SUMMARY_DAILY_CAP;

    // Fetching sources asks the Guardian, so once its cap is spent only books with saved sources can be summarized.
    const index = this.tasks.findIndex((task) => (task.sources ? guardianLeft : summaryLeft));
    if (index < 0) return null;
    const [task] = this.tasks.splice(index, 1);
    const withSummary = task.summary && summaryLeft;

    const startedAt = Date.now();
    this.logger.debug(`[discover.opinions_warm] [start] sources=${task.sources} summary=${withSummary} - Book opinions warm-up started`);
    this.tried.set(task.key, now);
    try {
      const result = await this.opinions.warm(task.book, withSummary);
      // A fetch from Audible alone counts too, so one cap bounds all of them.
      const fetched = result.guardianAsked || !!result.audibleOnly;
      if (fetched || result.summaryCalled) {
        await this.writeCount(day, {
          guardian: count.guardian + (fetched ? 1 : 0),
          summaries: count.summaries + (result.summaryCalled ? 1 : 0),
        });
      }
      this.logger.debug(
        `[discover.opinions_warm] [end] durationMs=${Date.now() - startedAt} sources=${task.sources} summary=${withSummary} summaryState=${result.summaryState} - Book opinions warmed`,
      );
      return withSummary ? 'summary' : 'sources';
    } catch (error) {
      this.logFailure('operation=warm', startedAt, error, 'Could not warm book opinions');
      return null;
    }
  }

  private async plan(now: number): Promise<void> {
    const startedAt = Date.now();
    this.plannedAt = now;
    try {
      const [pages, highly] = await Promise.all([
        this.pages.savedPages(new Date(now - ACTIVE_MS), MAX_PAGES),
        this.highly().catch((error: unknown) => {
          this.logFailure('operation=highly_recommended', startedAt, error, 'Could not list Highly recommended books');
          return [] as BuiltItem[];
        }),
      ]);
      const personal = pages.flatMap((sections) => sections.filter(({ kind }) => PERSONAL_KINDS.has(kind)).flatMap(({ items }) => items));
      const listed = pages.flatMap((sections) => sections.filter(({ kind }) => !PERSONAL_KINDS.has(kind)).flatMap(({ items }) => items));
      const summarize = new Set(highly.map((item) => opinionKey(opinionBook(item))));
      const books = new Map<string, OpinionBook>();
      for (const item of [...personal, ...listed, ...highly]) {
        if (books.size >= MAX_PLANNED) break;
        if (!item.title || !item.authors?.length) continue;
        const book = opinionBook(item);
        const key = opinionKey(book);
        const triedAt = this.tried.get(key);
        if (!books.has(key) && (triedAt === undefined || now - triedAt >= RETRY_MS)) books.set(key, book);
      }
      for (const [key, at] of this.tried) if (now - at >= RETRY_MS) this.tried.delete(key);

      const saved = await this.opinions.savedState([...books.values()], now);
      const tasks: WarmTask[] = [];
      const rewrites: WarmTask[] = [];
      for (const [key, book] of books) {
        const state = saved.get(key);
        const sources = state?.sourcesDue ?? true;
        const highlyRecommended = summarize.has(key);
        const needsTones = state?.needsTones ?? false;
        // Highly recommended books get a new summary, or one saved before critic tones rewritten, in their place.
        const summary = highlyRecommended && (!(state?.summarized ?? false) || needsTones);
        if (sources || summary) tasks.push({ key, book, sources, summary });
        // Other books' summaries saved before critic tones are rewritten after every Highly recommended book.
        if (!highlyRecommended && needsTones) rewrites.push({ key, book, sources: false, summary: true });
      }
      this.tasks = [...tasks, ...rewrites];
      this.logger.debug(
        `[discover.opinions_warm] [end] operation=plan durationMs=${Date.now() - startedAt} books=${books.size} tasks=${this.tasks.length} - Book opinions warm-up planned`,
      );
    } catch (error) {
      this.logFailure('operation=plan', startedAt, error, 'Could not plan the book opinions warm-up');
    }
  }

  private async readCount(day: string): Promise<DailyCount> {
    const saved = await this.cache.get<DailyCount>('opinion-warm', 'daily', day).catch(() => undefined);
    return { guardian: saved?.guardian ?? 0, summaries: saved?.summaries ?? 0 };
  }

  private async writeCount(day: string, count: DailyCount): Promise<void> {
    const startedAt = Date.now();
    await this.cache.set('opinion-warm', 'daily', day, count).catch((error: unknown) => {
      this.logFailure('operation=count', startedAt, error, 'Could not save the warm-up daily count');
    });
  }

  private logFailure(fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[discover.opinions_warm] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`,
    );
  }
}
