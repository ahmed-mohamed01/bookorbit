import { Logger } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sanitizeLogValue } from '../../../../common/utils/log-sanitize.utils';
import type { AiStepContext, AiStepRequest } from '../../../ai-jobs/ai-feature';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';

const logger = new Logger('StoryGuidePlus');

export function cardRequestDump(dir: string, ctx: AiStepContext<StoryGuideSubject>, step: 'profiles' | 'openings' | 'cards', unit: string) {
  const directory = join(dir, step);
  const nextAttempt = new Map<string, number>();

  async function write(key: string, request: AiStepRequest, outcome: { reply: string } | { errorClass: string }) {
    const started = Date.now();
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const contents = JSON.stringify({ step, unit, key, request, ...outcome });
      for (;;) {
        const n = nextAttempt.get(key) ?? 1;
        nextAttempt.set(key, n + 1);
        try {
          await writeFile(join(directory, `${unit}-${key}-${n}.json`), contents, { flag: 'wx', mode: 0o600 });
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
      logger.warn(
        `[story_guide.bench_dump] [fail] jobId=${ctx.job.id} bookId=${ctx.subject.bookId} step=${step} unit=${unit} key="${sanitizeLogValue(key)}" durationMs=${Date.now() - started} errorClass=${errorClass} error="${message}" - card request dump failed`,
      );
    }
  }

  return async (key: string, request: AiStepRequest, complete: () => ReturnType<AiStepContext['complete']>) => {
    let reply;
    try {
      reply = await complete();
    } catch (error) {
      await write(key, request, { errorClass: error instanceof Error ? error.name : 'UnknownError' });
      throw error;
    }
    await write(key, request, { reply: reply.text });
    return reply;
  };
}
