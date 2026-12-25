import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReadingAttemptRow } from '../../db/schema';
import {
  ACHIEVEMENT_EVENT_AUDIO_POSITION_DERIVED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  AUDIOBOOK_PROGRESS_CHANGED_EVENT,
} from '../achievement/achievement-events.service';
import { findLatestCompleted } from './reading-attempt-history.queries';
import * as queries from './reading-false-finish.queries';
import { ReadingFalseFinishService } from './reading-false-finish.service';
import { ReadingSessionRelinkService, type ReaderChangedSession } from './reading-session-relink.service';

vi.mock('./reading-attempt-history.queries');
vi.mock('./reading-false-finish.queries');

const TX = {} as never;
const SCOPE = { userId: 1, bookId: 2, timeZone: 'UTC' };

function read(id: number, change: Partial<ReadingAttemptRow> = {}): ReadingAttemptRow {
  return {
    id,
    userId: 1,
    bookId: 2,
    origin: 'audiobookshelf',
    startedOn: '2026-10-01',
    startInferred: true,
    endedOn: '2026-10-06',
    outcome: 'completed',
    externalProvider: null,
    externalId: null,
    rating: null,
    ratingExact: null,
    createdAt: new Date('2026-10-01T08:00:00Z'),
    updatedAt: new Date('2026-10-06T00:30:00Z'),
    ...change,
  } as ReadingAttemptRow;
}

function session(change: Partial<ReaderChangedSession> = {}, endProgress: number | null = 100): ReaderChangedSession {
  return {
    id: 5,
    sessionId: 's-5',
    attemptId: 10,
    before: { startedAt: new Date('2026-10-05T23:30:00Z'), endedAt: new Date('2026-10-06T00:30:00Z'), endProgress },
    after: null,
    ...change,
  };
}

describe('ReadingFalseFinishService', () => {
  let rows: ReadingAttemptRow[];
  let left: Record<number, { total: number; finished: boolean }>;
  let status: string;
  const repo = {
    findStatus: vi.fn(() => Promise.resolve({ status })),
    finishThreshold: vi.fn(() => Promise.resolve(98)),
    hasCompleted: vi.fn(() => Promise.resolve(rows.some((row) => row.outcome === 'completed'))),
    update: vi.fn((_tx: unknown, _userId: number, _bookId: number, id: number, patch: object) => {
      rows = rows.map((row) => (row.id === id ? { ...row, ...patch } : row));
      return Promise.resolve(rows.find((row) => row.id === id));
    }),
    absorb: vi.fn((_tx: unknown, _userId: number, keptId: number, absorbedId: number, change: object) => {
      rows = rows.filter((row) => row.id !== absorbedId).map((row) => (row.id === keptId ? { ...row, ...change } : row));
      return Promise.resolve(rows.find((row) => row.id === keptId));
    }),
    linkSessionsToRead: vi.fn(),
    project: vi.fn(),
  };
  const emit = vi.fn();
  const projectToKobo = vi.fn();
  let service: ReadingFalseFinishService;

  beforeEach(() => {
    vi.clearAllMocks();
    rows = [read(10)];
    left = { 10: { total: 3, finished: false } };
    status = 'read';
    vi.mocked(queries.findReads).mockImplementation(() => Promise.resolve(rows));
    vi.mocked(findLatestCompleted).mockImplementation(() => Promise.resolve(rows.findLast((row) => row.outcome === 'completed') ?? null));
    vi.mocked(queries.findLibraryId).mockResolvedValue(4);
    vi.mocked(queries.summarizeSessions).mockImplementation((_tx, { id }) => Promise.resolve(left[id] ?? { total: 0, finished: false }));
    vi.mocked(queries.removeRead).mockImplementation((_tx, { id }) => {
      rows = rows.filter((row) => row.id !== id);
      return Promise.resolve();
    });
    vi.mocked(queries.findLastPlace).mockResolvedValue(60);
    vi.mocked(queries.movePositionsBack).mockResolvedValue(true);
    service = new ReadingFalseFinishService(repo as never, { emit } as never, { projectToKobo } as never);
  });

  const undo = (...sessions: ReaderChangedSession[]) => service.undo(TX, SCOPE, sessions);

  it('reopens the read, moves the position to where its last session ended and tells the participants', async () => {
    const readUndone = vi.fn();
    service.register({ readUndone });

    await expect(undo(session())).resolves.toEqual({ status: 'reading', previousStatus: 'read', audioMoved: true });

    expect(repo.update).toHaveBeenCalledWith(TX, 1, 2, 10, { endedOn: null, outcome: null });
    expect(queries.movePositionsBack).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ percentage: 60, threshold: 98, since: new Date('2026-10-05T23:30:00Z') }),
    );
    expect(readUndone).toHaveBeenCalledExactlyOnceWith(TX, 1, 2, expect.any(Date));
  });

  it('takes back every finish one long night made', async () => {
    rows = [read(10), read(11, { startedOn: '2026-10-06' }), read(12, { startedOn: '2026-10-06', endedOn: null, outcome: null })];
    left = { 10: { total: 2, finished: false }, 11: { total: 1, finished: false }, 12: { total: 1, finished: false } };
    status = 'rereading';

    await expect(undo(session(), session({ id: 6, attemptId: 11 }))).resolves.toMatchObject({ status: 'reading' });

    expect(repo.absorb.mock.calls.map(([, , kept, absorbed]) => [kept, absorbed])).toEqual([
      [12, 11],
      [12, 10],
    ]);
    expect(rows).toEqual([expect.objectContaining({ id: 12, startedOn: '2026-10-01', outcome: null })]);
  });

  it('undoes one finish with one session, not the genuine one before it too', async () => {
    // A same-day reread that finished, its rows made by one late sync.
    const late = new Date('2026-10-06T09:00:00Z');
    rows = [read(10, { updatedAt: late }), read(11, { startedOn: '2026-10-06', createdAt: late, updatedAt: late })];
    left = { 10: { total: 1, finished: false }, 11: { total: 1, finished: false } };

    await expect(undo(session({ attemptId: 11 }))).resolves.toMatchObject({ status: 'rereading' });

    expect(rows.map(({ id, outcome }) => [id, outcome])).toEqual([
      [10, 'completed'],
      [11, null],
    ]);
  });

  it('moves only a position it moved before when no finish is undone', async () => {
    rows = [read(10, { endedOn: null, outcome: null })];
    status = 'reading';

    await expect(undo(session({}, 80))).resolves.toEqual({ status: 'reading', previousStatus: 'reading', audioMoved: true });

    expect(queries.movePositionsBack).toHaveBeenCalledWith(TX, expect.objectContaining({ percentage: 60, since: null }));
    expect(repo.project).not.toHaveBeenCalled();
  });

  it.each<[string, () => ReaderChangedSession]>([
    ['the session did not reach the threshold', () => session({}, 97)],
    ['the session only moved', () => session({ after: { ...session().before!, startedAt: new Date('2026-10-05T23:00:00Z') } })],
    ['the session belongs to another read', () => session({ attemptId: 99 })],
    ['the session was new', () => session({ before: null, after: session().before })],
  ])('keeps the finish when %s', async (_name, make) => {
    await expect(undo(make())).resolves.toBeNull();
    expect(repo.project).not.toHaveBeenCalled();
    expect(queries.movePositionsBack).not.toHaveBeenCalled();
  });

  it('accepts a finish dated a day off its session, and no further', async () => {
    rows = [read(10, { endedOn: '2026-10-07' })];
    await expect(undo(session())).resolves.not.toBeNull();

    rows = [read(10, { endedOn: '2026-10-08', updatedAt: new Date('2026-10-08T00:30:00Z') })];
    await expect(undo(session())).resolves.toBeNull();
  });

  it('never removes a rated read, though nothing is left in it', async () => {
    rows = [read(10, { rating: 4 })];
    left = {};

    await expect(undo(session())).resolves.toBeNull();
    expect(queries.removeRead).not.toHaveBeenCalled();
  });

  it('keeps an open read when the deleted session could belong to another one', async () => {
    vi.mocked(queries.movePositionsBack).mockResolvedValue(false);
    rows = [read(10, { origin: 'manual' }), read(12, { startedOn: '2026-10-06', endedOn: null, outcome: null })];
    left = {};
    status = 'rereading';

    await expect(undo(session({ attemptId: null }))).resolves.toBeNull();
    expect(rows).toHaveLength(2);
  });

  it('announces a reopened read to everyone, and an earlier finish only to Kobo', async () => {
    await service.announce(1, 2, { status: 'reading', previousStatus: 'read', audioMoved: true });
    expect(emit.mock.calls).toEqual([
      [AUDIOBOOK_PROGRESS_CHANGED_EVENT, { userId: 1, bookId: 2 }],
      [ACHIEVEMENT_EVENT_AUDIO_POSITION_DERIVED, { userId: 1, bookId: 2 }],
      [ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, { userId: 1, bookId: 2, newStatus: 'reading', previousStatus: 'read' }],
    ]);

    emit.mockClear();
    await service.announce(1, 2, { status: 'read', previousStatus: 'rereading', audioMoved: false });
    expect(emit).not.toHaveBeenCalled();
    expect(projectToKobo).toHaveBeenLastCalledWith(1, [2], 'read');
  });

  it('is announced by the session change only once that is committed', async () => {
    const steps: string[] = [];
    const undone = { status: 'reading' as const, previousStatus: 'read' as const, audioMoved: false };
    const falseFinish = {
      undo: vi.fn(() => Promise.resolve(undone)),
      announce: vi.fn(() => Promise.resolve(void steps.push('announced'))),
    };
    const relinkRepo = {
      bookTransaction: async (_userId: number, _bookId: number, callback: (tx: object) => Promise<unknown>) => {
        const result = await callback(TX);
        steps.push('committed');
        return result;
      },
      findInferredStarts: vi.fn().mockResolvedValue([]),
      findSessionReads: vi.fn().mockResolvedValue(new Map()),
      moveInferredStarts: vi.fn(),
    };
    const relink = new ReadingSessionRelinkService(relinkRepo as never, { notifyChanged: vi.fn() } as never, falseFinish as never);
    const changed = [session()];

    await relink.recordChange(SCOPE, () => Promise.resolve(changed));

    expect(falseFinish.undo).toHaveBeenCalledWith(TX, SCOPE, changed);
    expect(falseFinish.announce).toHaveBeenCalledWith(1, 2, undone);
    expect(steps).toEqual(['committed', 'announced']);
  });
});
