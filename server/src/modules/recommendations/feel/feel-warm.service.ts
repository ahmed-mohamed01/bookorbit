import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { appConfig } from '../../../config/config';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { workKey } from '../pipeline/work-identity';
import { FeelService } from './feel.service';

const MINUTE_MS = 60_000;
const TURN_LEASE_MS = 10 * MINUTE_MS;
const TURN_GAP_MS = 50_000;

/** Fills feel profiles for queued books, one a minute: Hardcover moods, and the AI's read within the server's daily cap. */
@Injectable()
export class FeelWarmService {
  private readonly logger = new Logger(FeelWarmService.name);
  private running = false;

  constructor(
    private readonly feel: FeelService,
    private readonly cache: DiscoverStoreRepository,
    @Inject(appConfig.KEY) private readonly app: Pick<ConfigType<typeof appConfig>, 'nodeEnv'>,
  ) {}

  @Interval(MINUTE_MS)
  async tick(): Promise<void> {
    if (this.app.nodeEnv === 'test' || this.running) return;
    this.running = true;
    const now = Date.now();
    const until = new Date(now + TURN_LEASE_MS);
    try {
      if (!(await this.cache.claimLease('feel', 'lease', 'turn', new Date(now), until))) return;
      try {
        await this.warmNext();
      } finally {
        await this.cache.releaseLease('feel', 'lease', 'turn', until, new Date(now + TURN_GAP_MS));
      }
    } catch (error) {
      this.logFailure('operation=turn', now, error, 'Could not take or end the feel warm-up turn');
    } finally {
      this.running = false;
    }
  }

  async warmNext(): Promise<'hardcover' | 'ai' | null> {
    const next = await this.feel.next();
    if (!next) return null;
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

  private logFailure(fields: string, startedAt: number, error: unknown, message: string): void {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const detail = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[discover.feel_warm] [fail] ${fields} durationMs=${Date.now() - startedAt} errorClass=${errorClass} error="${detail}" - ${message}`,
    );
  }
}
