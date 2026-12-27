import type { Logger } from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';

export async function writeReaderState(logger: Logger, operation: string, userId: number, run: () => Promise<void>): Promise<void> {
  const started = Date.now();
  logger.log(`[discover.${operation}] [start] userId=${userId} - updating reader state`);
  try {
    await run();
    logger.log(`[discover.${operation}] [end] userId=${userId} durationMs=${Date.now() - started} updated=true - updated reader state`);
  } catch (error) {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const message =
      error instanceof DrizzleQueryError ? 'Database statement failed' : error instanceof Error ? error.message : 'Reader state update failed';
    logger.warn(
      `[discover.${operation}] [fail] userId=${userId} durationMs=${Date.now() - started} errorClass=${sanitizeLogValue(errorClass)} error="${sanitizeLogValue(message)}" - updating reader state failed`,
    );
    throw error;
  }
}
