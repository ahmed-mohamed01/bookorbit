import { and, desc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import type { ReadingAttemptOrigin } from '@bookorbit/types';
import { readingAttempts, readingSessions, type ReadingAttemptRow } from '../../db/schema';
import type { AttemptTransaction } from './reading-attempt.repository';

/** The completed read that ended last; an undated one ranks behind every dated one. */
export async function findLatestCompleted(tx: AttemptTransaction, userId: number, bookId: number): Promise<ReadingAttemptRow | null> {
  const [row] = await tx
    .select()
    .from(readingAttempts)
    .where(
      and(
        eq(readingAttempts.userId, userId),
        eq(readingAttempts.bookId, bookId),
        eq(readingAttempts.outcome, 'completed'),
        isNull(readingAttempts.deletedAt),
      ),
    )
    .orderBy(sql`${readingAttempts.endedOn} desc nulls last`, desc(readingAttempts.id))
    .limit(1);
  return row ?? null;
}

/** Whether any reading or listening session on the book began after [since]. */
export async function hasSessionsSince(tx: AttemptTransaction, userId: number, bookId: number, since: Date): Promise<boolean> {
  const [row] = await tx
    .select({ value: sql<boolean>`true` })
    .from(readingSessions)
    .where(and(eq(readingSessions.userId, userId), eq(readingSessions.bookId, bookId), gt(readingSessions.startedAt, since)))
    .limit(1);
  return row?.value === true;
}

// Held without the key, as `ReadingAttemptRepository.findActive` is: a session being stored takes a share of its read's key.
export async function findByOriginAndEndedOn(
  tx: AttemptTransaction,
  userId: number,
  bookId: number,
  origin: ReadingAttemptOrigin,
  endedOn: string,
): Promise<ReadingAttemptRow | null> {
  const [row] = await tx
    .select()
    .from(readingAttempts)
    .where(
      and(
        eq(readingAttempts.userId, userId),
        eq(readingAttempts.bookId, bookId),
        eq(readingAttempts.origin, origin),
        eq(readingAttempts.endedOn, endedOn),
      ),
    )
    .limit(1)
    .for('no key update');
  return row ?? null;
}

export async function findDeletedActiveByOrigin(
  tx: AttemptTransaction,
  userId: number,
  bookId: number,
  origin: ReadingAttemptOrigin,
): Promise<ReadingAttemptRow | null> {
  const [row] = await tx
    .select()
    .from(readingAttempts)
    .where(
      and(
        eq(readingAttempts.userId, userId),
        eq(readingAttempts.bookId, bookId),
        eq(readingAttempts.origin, origin),
        isNull(readingAttempts.outcome),
        isNotNull(readingAttempts.deletedAt),
      ),
    )
    .limit(1)
    .for('no key update');
  return row ?? null;
}
