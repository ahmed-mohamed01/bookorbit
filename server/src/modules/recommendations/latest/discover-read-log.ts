import type { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';

export async function logDiscoverRead<T>(
  logger: Logger,
  event: string,
  userId: number,
  load: () => Promise<T>,
  outcome: (result: T) => string,
): Promise<T> {
  const start = Date.now();
  logger.log(`[${event}] [start] userId=${userId} - reading Discover data`);
  try {
    const result = await load();
    logger.log(`[${event}] [end] userId=${userId} durationMs=${Date.now() - start} ${outcome(result)} - read Discover data`);
    return result;
  } catch (error) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(
      `[${event}] [fail] userId=${userId} durationMs=${Date.now() - start} errorClass=${sanitizeLogValue(name)} error="${sanitizeLogValue(message)}" - could not read Discover data`,
    );
    throw error;
  }
}
