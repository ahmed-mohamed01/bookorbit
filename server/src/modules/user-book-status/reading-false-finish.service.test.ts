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

/** The session at 80%, changed to end at `endProgress` and, with `endedAt`, at another time. */
function edited(endProgress: number | null, endedAt = '2026-10-06T00:30:00Z'): ReaderChangedSession {
  const { before } = session({}, 80);
  return session({ before, after: { ...before!, endedAt: new Date(endedAt), endProgress } });
}

const lastPlace = (endProgress: number, endedAt: string, newestEndedAt = endedAt) => ({
  endProgress,
  endedAt: new Date(endedAt),
  newestEndedAt: new Date(newestEndedAt),
});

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
    project: vi.fn((_tx: unknown, _userId: number, _bookId: number, shown: { status: string }) => {
      status = shown.status;
    }),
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

  it.each<[string, Partial<ReadingAttemptRow>]>([
    ['', {}],
    [', linked to Hardcover or not', { externalProvider: 'hardcover', externalId: '76' }],
  ])('reopens the read, moves the position to where its last session ended and tells the participants%s', async (_name, link) => {
    const readUndone = vi.fn();
    service.register({ readUndone });
    rows = [read(10, link)];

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

  it('takes back the finish before a reread its reader opened by hand after that night', async () => {
    const restart = { origin: 'manual', startedOn: '2026-10-06', startInferred: false, endedOn: null, outcome: null } as const;
    rows = [read(10), read(12, { ...restart, createdAt: new Date('2026-10-06T08:00:00Z') })];
    left = { 10: { total: 1, finished: false }, 12: { total: 1, finished: false } };
    status = 'rereading';

    await expect(undo(session())).resolves.toMatchObject({ status: 'reading', previousStatus: 'rereading' });
    expect(repo.absorb.mock.calls.map(([, , kept, absorbed]) => [kept, absorbed])).toEqual([[12, 10]]);

    // Opened before that night, it is no restart after it: the finish stands, and no position was moved before.
    rows = [read(10), read(12, { ...restart, createdAt: new Date('2026-10-05T20:00:00Z') })];
    vi.mocked(queries.movePositionsBack).mockResolvedValue(false);
    await expect(undo(session())).resolves.toBeNull();
    expect(repo.absorb).toHaveBeenCalledTimes(1);
  });

  it('never removes a read opened by hand, though nothing is left in it', async () => {
    rows = [read(12, { origin: 'manual', endedOn: null, outcome: null, createdAt: new Date('2026-10-06T08:00:00Z') })];
    left = {};
    status = 'reading';
    vi.mocked(queries.movePositionsBack).mockResolvedValue(false);

    await expect(undo(session({ attemptId: 12 }))).resolves.toBeNull();
    expect(queries.removeRead).not.toHaveBeenCalled();
  });

  it('takes the place back to the last session left when the last ones are deleted, whatever the read', async () => {
    rows = [read(10, { origin: 'manual', endedOn: null, outcome: null })];
    status = 'reading';
    vi.mocked(queries.findLastSessionPlace).mockResolvedValue(lastPlace(40, '2026-10-05T22:00:00Z'));

    await expect(
      undo(session({}, 80), session({ id: 6, before: { ...session().before!, startedAt: new Date('2026-10-05T22:30:00Z') } }, 70)),
    ).resolves.toEqual({
      status: 'reading',
      previousStatus: 'reading',
      audioMoved: true,
    });

    expect(queries.movePositionsBack).toHaveBeenCalledExactlyOnceWith(
      TX,
      expect.objectContaining({
        percentage: 40,
        since: new Date('2026-10-05T22:30:00Z'),
        tail: {
          until: new Date('2026-10-06T00:40:00Z'),
          settledBefore: expect.any(Date),
          after: new Date('2026-10-05T22:00:00Z'),
          graceSeconds: 600,
        },
      }),
    );
    expect(repo.project).not.toHaveBeenCalled();
  });

  it('tells the participants of a place that fell back with no read open, and not under an open read', async () => {
    const readUndone = vi.fn();
    service.register({ readUndone });
    // Finished by hand: the finish stands, and only the place falls back.
    rows = [read(10, { origin: 'manual' })];
    vi.mocked(queries.findLastSessionPlace).mockResolvedValue(lastPlace(40, '2026-10-05T22:00:00Z'));

    await expect(undo(session({}, 80))).resolves.toEqual({ status: 'read', previousStatus: 'read', audioMoved: true });
    expect(readUndone).toHaveBeenCalledExactlyOnceWith(TX, 1, 2, expect.any(Date));

    readUndone.mockClear();
    rows = [read(10, { origin: 'manual', endedOn: null, outcome: null })];
    status = 'reading';
    await undo(session({}, 80));
    expect(readUndone).not.toHaveBeenCalled();
  });

  it('takes the place to the lowered end of a last session that now ends later', async () => {
    rows = [read(10, { origin: 'manual', endedOn: null, outcome: null })];
    status = 'reading';
    vi.mocked(queries.findLastSessionPlace).mockResolvedValue(lastPlace(50, '2026-10-06T01:30:00Z'));

    await expect(undo(edited(50, '2026-10-06T01:30:00Z'))).resolves.toMatchObject({ audioMoved: true });

    expect(queries.movePositionsBack).toHaveBeenCalledExactlyOnceWith(TX, expect.objectContaining({ percentage: 50 }));
  });

  it.each<[string, Partial<ReadingAttemptRow>]>([
    ['', {}],
    [', linked to Hardcover or not', { externalProvider: 'hardcover', externalId: '77' }],
  ])('removes a reread opened by hand over a finish once its listening is gone, back to Read at the end%s', async (_name, link) => {
    const restart = { origin: 'manual', startedOn: '2026-10-20', startInferred: false, endedOn: null, outcome: null, ...link } as const;
    rows = [read(10, link.externalId ? { externalProvider: 'hardcover', externalId: '76' } : {}), read(12, restart)];
    left = { 10: { total: 3, finished: true } };
    status = 'rereading';
    vi.mocked(queries.findLastSessionPlace).mockResolvedValue(lastPlace(100, '2026-10-06T00:30:00Z'));
    const replay = { startedAt: new Date('2026-10-20T08:00:00Z'), endedAt: new Date('2026-10-20T08:30:00Z'), endProgress: 9 };

    await expect(undo(session({ attemptId: 12, before: replay }))).resolves.toEqual({
      status: 'read',
      previousStatus: 'rereading',
      audioMoved: true,
    });

    expect(queries.removeRead).toHaveBeenCalledExactlyOnceWith(TX, expect.objectContaining({ id: 12 }), expect.any(Date));
    expect(repo.absorb).not.toHaveBeenCalled();
    expect(queries.movePositionsBack).toHaveBeenCalledExactlyOnceWith(
      TX,
      expect.objectContaining({
        percentage: 100,
        since: replay.startedAt,
        tail: expect.objectContaining({ until: new Date('2026-10-20T08:40:00Z') }),
      }),
    );
  });

  it.each<[string, Partial<ReadingAttemptRow>, Partial<ReadingAttemptRow>, number]>([
    ['listening is left in it', {}, {}, 1],
    ['its reader rated it', {}, { rating: 4 }, 0],
    ['the read before it was not finished', { outcome: 'abandoned' }, {}, 0],
  ])('keeps a reread opened by hand when %s', async (_name, before, restart, total) => {
    rows = [read(10, before), read(12, { origin: 'manual', startedOn: '2026-10-20', endedOn: null, outcome: null, ...restart })];
    left = { 10: { total: 3, finished: true }, 12: { total, finished: false } };
    status = 'rereading';
    vi.mocked(queries.findLastSessionPlace).mockResolvedValue(lastPlace(100, '2026-10-06T00:30:00Z'));
    vi.mocked(queries.movePositionsBack).mockResolvedValue(false);
    const replay = { startedAt: new Date('2026-10-20T08:00:00Z'), endedAt: new Date('2026-10-20T08:30:00Z'), endProgress: 9 };

    await expect(undo(session({ attemptId: 12, before: replay }))).resolves.toBeNull();

    expect(queries.removeRead).not.toHaveBeenCalled();
    // A read is still open, so nothing is put at the end.
    expect(queries.movePositionsBack).not.toHaveBeenCalledWith(TX, expect.objectContaining({ tail: expect.anything() }));
  });

  it.each<[string, ReturnType<typeof lastPlace> | null, ReaderChangedSession]>([
    ['a later session is left', lastPlace(40, '2026-10-06T09:00:00Z'), session({}, 80)],
    ['a later session that knows no place is left', lastPlace(40, '2026-10-05T22:00:00Z', '2026-10-06T09:00:00Z'), session({}, 80)],
    ['the last session left reached the end', lastPlace(100, '2026-10-05T22:00:00Z'), session({}, 80)],
    ['no session that knows its place is left', null, session({}, 80)],
    ['the session was entered by hand', lastPlace(40, '2026-10-05T22:00:00Z'), session({ sessionId: 'manual:1' }, 80)],
    ['the session knew no place', lastPlace(40, '2026-10-05T22:00:00Z'), session({}, null)],
    ['the end of the session was raised', lastPlace(90, '2026-10-06T00:30:00Z'), edited(90)],
    ['the end of the session was cleared', lastPlace(40, '2026-10-05T22:00:00Z'), edited(null)],
  ])('leaves the place when %s', async (_name, last, changed) => {
    rows = [read(10, { origin: 'manual', endedOn: null, outcome: null })];
    status = 'reading';
    vi.mocked(queries.findLastSessionPlace).mockResolvedValue(last);

    await expect(undo(changed)).resolves.toBeNull();
    expect(queries.movePositionsBack).not.toHaveBeenCalled();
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
