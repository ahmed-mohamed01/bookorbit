import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { STORY_GUIDE_FEATURE } from '@bookorbit/types';
import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import type { AiJobRow } from '../../../../db/schema';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { MainVolume } from './series-state';
import { SeriesStateRepository } from './series-state.repository';

const EVENT = 'story_guide.series_state';
const MAX_RECORDED_GAPS = 200;

@Injectable()
export class SeriesStateService implements OnModuleInit {
  private readonly logger = new Logger(SeriesStateService.name);

  constructor(private readonly repo: SeriesStateRepository) {}

  async onModuleInit(): Promise<void> {
    const started = Date.now();
    const event = 'story_guide.series_schema';
    this.logger.log(`[${event}] [start] - applying series state schema`);
    try {
      await this.repo.bootstrap();
      this.logger.log(`[${event}] [end] durationMs=${Date.now() - started} - series state schema ready`);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.error(
        `[${event}] [fail] durationMs=${Date.now() - started} errorClass=${errorClass} error="${message}" - series state schema failed`,
      );
      throw error;
    }
  }

  async resolve(subject: Pick<StoryGuideSubject, 'bookId' | 'key'>): Promise<Pick<StoryGuideSubject, 'volume' | 'seed'>> {
    const started = Date.now();
    const meta = await this.repo.volume(subject.bookId);
    if (!meta?.seriesId || !meta.seriesIndex || meta.seriesUnit === 'chapter' || meta.seriesUnit === 'issue') return {};
    const { seriesId, seriesIndex: index } = meta;
    const position = Number(index);
    if (!Number.isSafeInteger(Math.trunc(position))) return {};
    if (!/^[0-9]+(\.0+)?$/.test(index)) return { volume: { seriesId, index, position, role: 'side', prev: null } };
    const volume: MainVolume = { seriesId, index, position, role: 'main', prev: null };
    for (const id of await this.repo.unpublishedJobs(seriesId)) {
      await this.record({ id, feature: STORY_GUIDE_FEATURE, status: 'completed' });
    }
    const previous = await this.repo.nearest(seriesId, position, subject.key).catch((error: unknown) => {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${EVENT}] [fail] bookId=${subject.bookId} seriesId=${seriesId} durationMs=${Date.now() - started} errorClass=${errorClass} error="${message}" - seed lookup failed`,
      );
      return undefined;
    });
    if (!previous) return { volume };
    if (previous.indexClash) {
      this.logger.warn(
        `[${EVENT}] [end] bookId=${subject.bookId} seriesId=${seriesId} durationMs=${Date.now() - started} position=${previous.state.volume.position} - multiple built texts at the seed position; selected the lowest book ID`,
      );
    }
    const start = previous.state.volume.position + 1;
    const gaps = Array.from({ length: Math.min(MAX_RECORDED_GAPS, Math.max(0, position - start)) }, (_, offset) => start + offset);
    return {
      volume: {
        ...volume,
        prev: previous.subjectKey,
        ...(gaps.length && { gaps }),
        ...(position - start > MAX_RECORDED_GAPS && { gapThrough: position - 1 }),
      },
      seed: previous.state,
    };
  }

  async record(row: Pick<AiJobRow, 'id' | 'feature' | 'status'>): Promise<void> {
    if (row.status !== 'completed') return;
    const started = Date.now();
    this.logger.log(`[${EVENT}] [start] jobId=${row.id} - recording closing state`);
    try {
      const saved = await this.repo.publish(row.feature, row.id);
      this.logger.log(`[${EVENT}] [end] jobId=${row.id} durationMs=${Date.now() - started} saved=${saved} - closing state processed`);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      this.logger.warn(
        `[${EVENT}] [fail] jobId=${row.id} durationMs=${Date.now() - started} errorClass=${errorClass} error="${message}" - closing state not saved`,
      );
    }
  }
}
