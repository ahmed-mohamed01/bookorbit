import { vi } from 'vitest';
import * as history from '../../src/modules/user-book-status/reading-attempt-history.queries';
import { makeFakeRepo } from './reading-attempt-repository.fake';

export function makeFakeAttemptHistory() {
  const fake = makeFakeRepo();
  const { rows } = fake;
  const sessionStarts: Array<{ userId: number; bookId: number; startedAt: Date }> = [];
  const reads = {
    findLatestCompleted: vi.fn((_tx: object, userId: number, bookId: number) =>
      Promise.resolve(
        rows
          .filter((row) => row.userId === userId && row.bookId === bookId && row.outcome === 'completed' && row.deletedAt === null)
          .sort((a, b) => (b.endedOn ?? '').localeCompare(a.endedOn ?? '') || b.id - a.id)[0] ?? null,
      ),
    ),
    hasSessionsSince: vi.fn((_tx: object, userId: number, bookId: number, since: Date) =>
      Promise.resolve(sessionStarts.some((s) => s.userId === userId && s.bookId === bookId && s.startedAt.getTime() > since.getTime())),
    ),
    findByOriginAndEndedOn: vi.fn((_tx: object, userId: number, bookId: number, origin: string, endedOn: string) =>
      Promise.resolve(rows.find((row) => row.userId === userId && row.bookId === bookId && row.origin === origin && row.endedOn === endedOn) ?? null),
    ),
    findDeletedActiveByOrigin: vi.fn((_tx: object, userId: number, bookId: number, origin: string) =>
      Promise.resolve(
        rows.find(
          (row) => row.userId === userId && row.bookId === bookId && row.origin === origin && row.outcome === null && row.deletedAt !== null,
        ) ?? null,
      ),
    ),
  };
  vi.mocked(history.findLatestCompleted).mockImplementation(reads.findLatestCompleted);
  vi.mocked(history.hasSessionsSince).mockImplementation(reads.hasSessionsSince);
  vi.mocked(history.findByOriginAndEndedOn).mockImplementation(reads.findByOriginAndEndedOn);
  vi.mocked(history.findDeletedActiveByOrigin).mockImplementation(reads.findDeletedActiveByOrigin);
  return { ...fake, sessionStarts, reads };
}
