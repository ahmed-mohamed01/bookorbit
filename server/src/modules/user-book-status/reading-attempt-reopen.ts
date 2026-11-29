import { toDateKeyInTimeZone } from '../../common/utils/timezone.utils';
import type * as history from './reading-attempt-history.queries';
import type { AttemptTransaction, ReadingAttemptRepository } from './reading-attempt.repository';

export const REOPEN_RECENT_FINISH_MS = 24 * 60 * 60 * 1000;

/**
 * A finish heard again rather than a new read: the latest completed read ended on [occurredOn] or
 * later and nothing has been read or played since it was closed. A player left running past the end
 * (its owner asleep, or the headset away) keeps pushing the same finish, and a position that bounces
 * off the end looks like a reread; each used to open, then close, another empty read of the book.
 */
export async function repeatsLatestFinish(
  repo: Pick<typeof history, 'findLatestCompleted' | 'hasSessionsSince'>,
  tx: AttemptTransaction,
  userId: number,
  bookId: number,
  occurredOn: string,
  sameDayOnly = false,
): Promise<boolean> {
  const finished = await repo.findLatestCompleted(tx, userId, bookId);
  if (!finished?.endedOn || (sameDayOnly ? finished.endedOn !== occurredOn : finished.endedOn < occurredOn)) return false;
  return !(await repo.hasSessionsSince(tx, userId, bookId, finished.updatedAt));
}

export function isRecentFinish(
  latest: Awaited<ReturnType<ReadingAttemptRepository['findLatest']>>,
  now: Date,
  timeZone = 'UTC',
): latest is NonNullable<typeof latest> {
  const cutoff = new Date(now.getTime() - REOPEN_RECENT_FINISH_MS);
  return (
    !!latest &&
    latest.outcome === 'completed' &&
    latest.endedOn !== null &&
    latest.updatedAt >= cutoff &&
    latest.updatedAt <= now &&
    latest.endedOn >= toDateKeyInTimeZone(cutoff, timeZone)
  );
}
