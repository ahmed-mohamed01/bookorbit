import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import type { BuiltItem } from '../pipeline/pick-scoring';
import { workKey } from '../pipeline/work-identity';
import { DiscoverSourceError } from '../providers/discover-source';
import { AwardMatcherService, unmatchedAwardItem } from './award-matcher.service';
import { parseAward, type AwardBook } from './award-parser';
import { AwardStoreRepository, type AwardItem } from './award-store.repository';
import { AWARDS, type AwardId } from './award.config';
import { WikipediaClient } from './wikipedia.client';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RETRY_MS = 6 * HOUR_MS;
const UNMATCHED_INTERVAL_MS = 24 * HOUR_MS;
const REFRESH_INTERVAL_MS = 7 * 24 * HOUR_MS;

/** A provider that answered last time may not this time, so a detail once found is not lost. */
function withEarlierDetails(item: BuiltItem, earlier: BuiltItem): BuiltItem {
  return {
    ...item,
    coverUrl: item.coverUrl ?? earlier.coverUrl,
    year: item.year ?? earlier.year,
    description: item.description ?? earlier.description,
    audibleId: item.audibleId ?? earlier.audibleId,
    isbn13: item.isbn13 ?? earlier.isbn13,
    ...(item.seriesName ? {} : { seriesName: earlier.seriesName, seriesIndex: earlier.seriesIndex }),
  };
}

@Injectable()
export class AwardRefreshService {
  private readonly logger = new Logger(AwardRefreshService.name);
  private running = false;

  constructor(
    private readonly store: AwardStoreRepository,
    private readonly wikipedia: WikipediaClient,
    private readonly matcher: AwardMatcherService,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
  ) {}

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test' || this.running) return;
    this.running = true;
    const startedAt = Date.now();
    try {
      const id = await this.store.takeDue(new Date(startedAt));
      if (id) await this.refresh(id);
    } catch (error) {
      this.logFailure(startedAt, error, 'Could not claim or reschedule an award');
    } finally {
      this.running = false;
    }
  }

  private async refresh(id: AwardId): Promise<void> {
    const startedAt = Date.now();
    this.logger.debug(`[discover.award_refresh] [start] awardId=${id} - award refresh started`);
    try {
      const items = await this.update(id);
      this.logger.debug(
        `[discover.award_refresh] [end] awardId=${id} durationMs=${Date.now() - startedAt} books=${items.length} unmatched=${items.filter(({ matched }) => !matched).length} - award refresh saved`,
      );
    } catch (error) {
      this.logFailure(startedAt, error, 'Could not refresh the award', id);
      await this.store.recordFailure(id, new Date(Date.now() + RETRY_MS));
    }
  }

  private async update(id: AwardId): Promise<AwardItem[]> {
    const config = AWARDS.find((award) => award.id === id)!;
    const saved = await this.store.find(id);
    const result = parseAward(await this.wikipedia.wikitext(config.page), config);
    if (!result || result.year < (saved?.year ?? 0) || result.year > new Date().getFullYear()) {
      throw new DiscoverSourceError('The award page has no usable result', 'lookup');
    }

    const known = new Map(saved?.items.flatMap(({ item, matched }) => (matched ? [[item.workKey, item]] : [])));
    const items: AwardItem[] = [];
    for (const book of result.books) {
      const { title, authors, reason } = unmatchedAwardItem(book);
      const match = known.get(workKey(book));
      const kept = match && { item: { ...match, title, authors, reason }, matched: true };
      // A provider that was down may have had the missing cover.
      const found = kept?.item.coverUrl ? kept : await this.match(id, book);
      items.push(kept && found.matched ? { item: withEarlierDetails(found.item, kept.item), matched: true } : (kept ?? found));
    }

    const refreshedAt = new Date();
    const interval = items.every(({ matched }) => matched) ? REFRESH_INTERVAL_MS : UNMATCHED_INTERVAL_MS;
    await this.store.save({ awardId: id, year: result.year, items, refreshedAt }, new Date(refreshedAt.getTime() + interval));
    return items;
  }

  private async match(id: AwardId, book: AwardBook): Promise<AwardItem> {
    const startedAt = Date.now();
    try {
      const { item, matched } = await this.matcher.match(book);
      return { item, matched };
    } catch (error) {
      this.logFailure(startedAt, error, 'Could not match a book', id);
      return { item: unmatchedAwardItem(book), matched: false };
    }
  }

  private logFailure(startedAt: number, error: unknown, fallback: string, id?: AwardId): void {
    const award = id ? `awardId=${id} ` : '';
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    const message = error instanceof DiscoverSourceError ? error.message : fallback;
    this.logger.warn(
      `[discover.award_refresh] [fail] ${award}durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${sanitizeLogValue(message)}" - award refresh failed`,
    );
  }
}
