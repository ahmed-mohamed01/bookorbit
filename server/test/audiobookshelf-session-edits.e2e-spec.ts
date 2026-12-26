import { randomUUID } from 'crypto';
import { and, eq, sql } from 'drizzle-orm';

import * as schema from '../src/db/schema';
import { AudiobookshelfRepository } from '../src/modules/audiobookshelf/audiobookshelf.repository';
import type { AbsMappedSession } from '../src/modules/audiobookshelf/audiobookshelf-sessions.util';
import { AudiobookshelfSchemaBootstrapService } from '../src/modules/audiobookshelf/audiobookshelf-schema-bootstrap.service';
import { ReadingSessionRepository } from '../src/modules/reading-session/reading-session.repository';
import { ReadingAttemptRepository } from '../src/modules/user-book-status/reading-attempt.repository';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const TIME_ZONE = 'UTC';

/**
 * Audiobookshelf sends the same sessions on every sync, so a session its reader changed or deleted has
 * to survive the next one, whichever of the two commits first. Only real row locks can show that.
 */
describe('Audiobookshelf ingest and reader changes (e2e)', { timeout: 60_000 }, () => {
  let ctx!: E2EContext;
  let abs!: AudiobookshelfRepository;
  let sessions!: ReadingSessionRepository;
  let userId!: number;
  let libraryId!: number;
  let libraryFolderId!: number;

  async function seedBook(place = { libraryId, libraryFolderId }): Promise<number> {
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ ...place, folderPath: `/e2e/abs-edits/${randomUUID()}` })
      .returning({ id: schema.books.id });
    return book!.id;
  }

  async function seedFile(bookId: number, place = { libraryId, libraryFolderId }): Promise<number> {
    const name = `${randomUUID()}.m4b`;
    const [row] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId,
        libraryFolderId: place.libraryFolderId,
        absolutePath: `/e2e/abs-edits/${name}`,
        relPath: name,
        ino: BigInt(bookId),
        sizeBytes: 1,
        format: 'm4b',
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    return row!.id;
  }

  function session(bookId: number, day: string, overrides: Partial<AbsMappedSession> = {}): AbsMappedSession {
    const startedAt = overrides.startedAt ?? new Date(`${day}T10:00:00.000Z`);
    const durationSeconds = overrides.durationSeconds ?? 600;
    return {
      sessionId: `abs:${randomUUID()}`,
      bookId,
      bookFileId: null,
      libraryId,
      startedAt,
      endedAt: new Date(startedAt.getTime() + durationSeconds * 1000),
      durationSeconds,
      endProgress: 20,
      ...overrides,
    };
  }

  async function stored(sessionId: string) {
    const [row] = await ctx.db
      .select()
      .from(schema.readingSessions)
      .where(and(eq(schema.readingSessions.userId, userId), eq(schema.readingSessions.sessionId, sessionId)));
    return row;
  }

  async function secondsOn(day: string, inLibrary = libraryId): Promise<number> {
    const result = await ctx.db.execute<{ seconds: number }>(
      sql`select coalesce(sum(reading_seconds), 0)::int as seconds from user_reading_daily_stats where user_id = ${userId} and library_id = ${inLibrary} and day = ${day}::date`,
    );
    return result.rows[0]!.seconds;
  }

  /** Resolves once `count` other connections wait on a lock, so the test knows both sides have met. */
  async function untilBlocked(count = 1): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await ctx.db.execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (result.rows[0]!.waiting >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Nothing waited on a lock');
  }

  type Tx = Parameters<Parameters<E2EContext['db']['transaction']>[0]>[0];

  /** Runs `work` in a transaction and leaves it open until the returned `commit` is called. */
  async function openTransaction(
    work: (tx: Tx) => Promise<unknown>,
    begin: (callback: (tx: Tx) => Promise<void>) => Promise<void> = (callback) => ctx.db.transaction(callback),
  ) {
    let release!: () => void;
    let ready!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (ready = resolve));
    const done = begin(async (tx) => {
      await work(tx);
      ready();
      await released;
    });
    await Promise.race([started, done]);
    return {
      commit: async () => {
        release();
        await done;
      },
    };
  }

  const scope = (bookId: number) => ({ userId, bookId, timeZone: TIME_ZONE });

  beforeAll(async () => {
    ctx = await createE2EContext();
    abs = ctx.app.get(AudiobookshelfRepository);
    sessions = ctx.app.get(ReadingSessionRepository, { strict: false });
    const [user] = await ctx.db
      .insert(schema.users)
      .values({ username: `abs-edits-${randomUUID().slice(0, 8)}`, name: 'ABS edits', passwordHash: 'unused' })
      .returning({ id: schema.users.id });
    userId = user!.id;
    ({ libraryId, libraryFolderId } = await seedLibrary(ctx.db, { rootPath: `/e2e/abs-edits-${randomUUID()}`, mode: 'book_per_folder' }));
  }, 90_000);

  afterAll(async () => {
    if (!ctx) return;
    if (userId) await ctx.db.delete(schema.users).where(eq(schema.users.id, userId));
    await closeE2EContext(ctx);
  });

  it('widens the source of a recorded deletion, and a second boot changes nothing', async () => {
    const length = async () => {
      const result = await ctx.db.execute<{ length: number }>(sql`
        select character_maximum_length as length from information_schema.columns
        where table_schema = 'public' and table_name = 'reading_session_deletions' and column_name = 'source'`);
      return result.rows[0]!.length;
    };
    expect(await length()).toBe(20);
    await ctx.app.get(AudiobookshelfSchemaBootstrapService, { strict: false }).onApplicationBootstrap();
    expect(await length()).toBe(20);
  });

  it('keeps a deleted session away when Audiobookshelf sends it again', async () => {
    const bookId = await seedBook();
    const kept = session(bookId, '2026-03-01');
    const removed = session(bookId, '2026-03-02');
    await abs.ingestSessions(userId, TIME_ZONE, [removed, kept]);
    expect(await secondsOn('2026-03-02')).toBe(600);

    const id = (await stored(removed.sessionId))!.id;
    await ctx.db.transaction((tx) => sessions.deleteSessions(tx, scope(bookId), [id]));
    const again = await abs.ingestSessions(userId, TIME_ZONE, [{ ...removed, durationSeconds: 900 }, kept]);

    expect(await stored(removed.sessionId)).toBeUndefined();
    expect(again).toMatchObject({ insertedSessionIds: [], updated: 0, affectedSessionIds: [] });
    expect(await secondsOn('2026-03-02')).toBe(0);
    expect(await secondsOn('2026-03-01')).toBe(600);
  });

  it('keeps an edited session as its reader left it', async () => {
    const bookId = await seedBook();
    const edited = session(bookId, '2026-03-05', { endProgress: 40 });
    await abs.ingestSessions(userId, TIME_ZONE, [edited]);
    const id = (await stored(edited.sessionId))!.id;
    await ctx.db.transaction((tx) => sessions.changeSession(tx, scope(bookId), id, { durationSeconds: 120 }));
    const before = await stored(edited.sessionId);

    const earlier = session(bookId, '2026-03-04', { endProgress: 10 });
    const result = await abs.ingestSessions(userId, TIME_ZONE, [{ ...edited, durationSeconds: 1200, endProgress: 60 }, earlier]);

    expect(await stored(edited.sessionId)).toEqual(before);
    expect(result.insertedSessionIds).toEqual([earlier.sessionId]);
    expect(result.updated).toBe(0);
    expect(await secondsOn('2026-03-05')).toBe(120);
  });

  it('lets a delete that is still open win over an ingest that started after it', async () => {
    const bookId = await seedBook();
    const removed = session(bookId, '2026-03-08');
    await abs.ingestSessions(userId, TIME_ZONE, [removed]);
    const id = (await stored(removed.sessionId))!.id;

    const open = await openTransaction((tx) => sessions.deleteSessions(tx, scope(bookId), [id]));
    const ingest = abs.ingestSessions(userId, TIME_ZONE, [{ ...removed, durationSeconds: 900 }]);
    await untilBlocked();
    await open.commit();

    expect(await ingest).toMatchObject({ insertedSessionIds: [], updated: 0, affectedSessionIds: [] });
    expect(await stored(removed.sessionId)).toBeUndefined();
    expect(await secondsOn('2026-03-08')).toBe(0);
  });

  it('lets an edit that is still open win over an ingest that started after it', async () => {
    const bookId = await seedBook();
    const edited = session(bookId, '2026-03-10');
    await abs.ingestSessions(userId, TIME_ZONE, [edited]);
    const id = (await stored(edited.sessionId))!.id;

    const open = await openTransaction((tx) => sessions.changeSession(tx, scope(bookId), id, { durationSeconds: 60 }));
    const ingest = abs.ingestSessions(userId, TIME_ZONE, [{ ...edited, durationSeconds: 900 }]);
    await untilBlocked();
    await open.commit();

    expect((await ingest).updated).toBe(0);
    expect((await stored(edited.sessionId))!.durationSeconds).toBe(60);
    expect(await secondsOn('2026-03-10')).toBe(60);
  });

  it('applies a delete that arrives while an ingest is still open', async () => {
    const bookId = await seedBook();
    const removed = session(bookId, '2026-03-12');
    await abs.ingestSessions(userId, TIME_ZONE, [removed]);
    const id = (await stored(removed.sessionId))!.id;

    // Holding the daily totals stops the ingest after its upsert, with the session's row locked.
    const totals = await openTransaction((tx) => tx.execute(sql`select pg_advisory_xact_lock(${userId}::int, ${libraryId}::int)`));
    const ingest = abs.ingestSessions(userId, TIME_ZONE, [{ ...removed, durationSeconds: 900 }]);
    await untilBlocked();
    const remove = ctx.db.transaction((tx) => sessions.deleteSessions(tx, scope(bookId), [id]));
    await untilBlocked(2);
    await totals.commit();

    expect((await ingest).updated).toBe(1);
    expect(await remove).toHaveLength(1);
    expect(await stored(removed.sessionId)).toBeUndefined();
    expect(await secondsOn('2026-03-12')).toBe(0);
  });

  it('waits for a change a reader is making to any of its books, and then works from what they left', async () => {
    const attempts = ctx.app.get(ReadingAttemptRepository, { strict: false });
    const [firstBook, secondBook] = [await seedBook(), await seedBook()];
    const later = session(secondBook, '2026-03-15', { endProgress: 50 });
    await abs.ingestSessions(userId, TIME_ZONE, [later]);
    const id = (await stored(later.sessionId))!.id;
    const gain = (await stored(later.sessionId))!.progressDelta;

    const change = await openTransaction(
      (tx) => sessions.changeSession(tx, scope(secondBook), id, { durationSeconds: 60 }),
      (callback) => attempts.bookTransaction(userId, secondBook, callback),
    );
    const earlier = session(secondBook, '2026-03-14', { endProgress: 30 });
    const ingest = abs.ingestSessions(userId, TIME_ZONE, [earlier, session(firstBook, '2026-03-14')]);
    await untilBlocked();
    const waiting = await ctx.db.execute<{ event: string }>(
      sql`select wait_event as event from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    await change.commit();

    expect(waiting.rows).toEqual([{ event: 'advisory' }]);
    expect((await ingest).insertedSessionIds).toHaveLength(2);
    expect(await stored(later.sessionId)).toMatchObject({ durationSeconds: 60, progressDelta: gain });
  });

  describe('what a session its reader moved or deleted leaves behind', () => {
    async function threeDays(month: string) {
      const bookId = await seedBook();
      const [first, second, third] = [10, 20, 30].map((endProgress, index) => session(bookId, `${month}-0${index + 1}`, { endProgress }));
      await abs.ingestSessions(userId, TIME_ZONE, [first!, second!, third!]);
      return { bookId, second: second!, third: third!, id: (await stored(second!.sessionId))!.id };
    }

    it('keeps the gain of the session after one that was moved past it', async () => {
      const { bookId, second, third, id } = await threeDays('2025-03');
      await ctx.db.transaction((tx) => sessions.moveSessions(tx, scope(bookId), [id], new Date('2025-03-04T10:00:00.000Z')));

      await abs.ingestSessions(userId, TIME_ZONE, [third, second]);

      expect((await stored(second.sessionId))!.progressDelta).toBe(10);
      expect((await stored(third.sessionId))!.progressDelta).toBe(10);
    });

    it('does not hand the gain of a deleted session to the one after it', async () => {
      const { bookId, second, third, id } = await threeDays('2025-04');
      await ctx.db.transaction((tx) => sessions.deleteSessions(tx, scope(bookId), [id]));

      await abs.ingestSessions(userId, TIME_ZONE, [third, second]);

      expect(await stored(second.sessionId)).toBeUndefined();
      expect((await stored(third.sessionId))!.progressDelta).toBe(10);
    });

    it('leaves the gains alone when a session without a position lands between them', async () => {
      const { bookId, third, id } = await threeDays('2025-11');
      await ctx.db.transaction((tx) => sessions.moveSessions(tx, scope(bookId), [id], new Date('2025-11-04T10:00:00.000Z')));

      await abs.ingestSessions(userId, TIME_ZONE, [session(bookId, '2025-11-02', { endProgress: null })]);

      expect((await stored(third.sessionId))!.progressDelta).toBe(10);
    });

    it('gives the session after a deleted one only what it plays on', async () => {
      const { bookId, third, id } = await threeDays('2025-07');
      await ctx.db.transaction((tx) => sessions.deleteSessions(tx, scope(bookId), [id]));

      const longer = { ...third, durationSeconds: 900, endedAt: new Date(third.startedAt.getTime() + 900_000) };
      await abs.ingestSessions(userId, TIME_ZONE, [longer]);
      expect((await stored(third.sessionId))!.progressDelta).toBe(10);

      await abs.ingestSessions(userId, TIME_ZONE, [{ ...longer, endProgress: 35.5 }]);
      expect((await stored(third.sessionId))!.progressDelta).toBe(15.5);
    });
  });

  it('measures a late session, corrects the one after it, and fills in a gain that was never worked out', async () => {
    const bookId = await seedBook();
    const [first, late, last] = [10, 20, 30].map((endProgress, index) => session(bookId, `2025-08-0${index + 1}`, { endProgress }));
    await abs.ingestSessions(userId, TIME_ZONE, [last!, first!]);
    expect((await stored(last!.sessionId))!.progressDelta).toBe(20);

    await abs.ingestSessions(userId, TIME_ZONE, [late!]);
    expect((await stored(late!.sessionId))!.progressDelta).toBe(10);
    expect((await stored(last!.sessionId))!.progressDelta).toBe(10);

    await abs.ingestSessions(userId, TIME_ZONE, [{ ...late!, endProgress: 24 }]);
    expect((await stored(late!.sessionId))!.progressDelta).toBe(14);
    expect((await stored(last!.sessionId))!.progressDelta).toBe(6);

    await ctx.db.update(schema.readingSessions).set({ progressDelta: null }).where(eq(schema.readingSessions.sessionId, first!.sessionId));
    await abs.ingestSessions(userId, TIME_ZONE, [{ ...first!, durationSeconds: 900 }]);
    expect((await stored(first!.sessionId))!.progressDelta).toBe(10);
    await ctx.db.update(schema.readingSessions).set({ progressDelta: null }).where(eq(schema.readingSessions.sessionId, first!.sessionId));
    await abs.ingestSessions(userId, TIME_ZONE, [{ ...first!, durationSeconds: 900 }]);
    expect((await stored(first!.sessionId))!.progressDelta).toBe(10);
  });

  it('has no gain for a session without a position, and measures it once it has one', async () => {
    const bookId = await seedBook();
    const [first, second] = [10, 20].map((endProgress, index) => session(bookId, `2025-09-0${index + 1}`, { endProgress }));
    await abs.ingestSessions(userId, TIME_ZONE, [first!, second!]);

    await abs.ingestSessions(userId, TIME_ZONE, [{ ...second!, endProgress: null }]);
    expect(await stored(second!.sessionId)).toMatchObject({ endProgress: null, progressDelta: null });

    await abs.ingestSessions(userId, TIME_ZONE, [{ ...second!, endProgress: 22 }]);
    expect((await stored(second!.sessionId))!.progressDelta).toBe(12);
  });

  it('adds up steps too small to show on their own', async () => {
    const played = session(await seedBook(), '2025-10-01', { endProgress: 10 });
    for (const endProgress of [10, 10.004, 10.008]) await abs.ingestSessions(userId, TIME_ZONE, [{ ...played, endProgress }]);
    expect((await stored(played.sessionId))!.progressDelta).toBeCloseTo(10.01, 4);
  });

  it('files its sessions as listening, those stored before included', async () => {
    const played = session(await seedBook(), '2025-05-01');
    await abs.ingestSessions(userId, TIME_ZONE, [played]);
    expect((await stored(played.sessionId))!.sessionType).toBe('listen');

    await ctx.db.update(schema.readingSessions).set({ sessionType: 'read' }).where(eq(schema.readingSessions.sessionId, played.sessionId));
    await ctx.app.get(AudiobookshelfSchemaBootstrapService).onApplicationBootstrap();
    expect((await stored(played.sessionId))!.sessionType).toBe('listen');
  });

  it('keeps a session with its own book, file and read when its item is linked to another book', async () => {
    const from = await seedBook();
    const other = await seedLibrary(ctx.db, { rootPath: `/e2e/abs-edits-${randomUUID()}`, mode: 'book_per_folder' });
    const to = await seedBook(other);
    const [fromFile, toFile] = [await seedFile(from), await seedFile(to, other)];
    await ctx.db.insert(schema.readingAttempts).values({ userId, bookId: to, startedOn: '2025-05-01', origin: 'manual' });
    const played = session(from, '2025-06-01', { bookFileId: fromFile });
    await abs.ingestSessions(userId, TIME_ZONE, [played]);
    const grown = {
      ...played,
      bookId: to,
      bookFileId: toFile,
      libraryId: other.libraryId,
      durationSeconds: 900,
      endedAt: new Date(played.startedAt.getTime() + 900_000),
    };

    const attempts = ctx.app.get(ReadingAttemptRepository, { strict: false });
    const edit = await openTransaction(
      () => Promise.resolve(),
      (callback) => attempts.bookTransaction(userId, from, callback),
    );
    const ingest = abs.ingestSessions(userId, TIME_ZONE, [grown]);
    await untilBlocked();
    await edit.commit();
    await ingest;

    expect(await stored(played.sessionId)).toMatchObject({ bookId: from, bookFileId: fromFile, attemptId: null, durationSeconds: 900 });
    expect([await secondsOn('2025-06-01'), await secondsOn('2025-06-01', other.libraryId)]).toEqual([900, 0]);
    expect(await abs.ingestSessions(userId, TIME_ZONE, [grown])).toMatchObject({ updated: 0, affectedSessionIds: [] });
  });
});
