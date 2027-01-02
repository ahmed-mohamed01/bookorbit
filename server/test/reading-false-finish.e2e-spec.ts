import { randomUUID } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import type { RequestUser } from '../src/common/types/request-user';
import * as schema from '../src/db/schema';
import {
  AchievementEventsService,
  ACHIEVEMENT_EVENT_AUDIO_POSITION_DERIVED,
  ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED,
  type BookStatusChangedPayload,
} from '../src/modules/achievement/achievement-events.service';
import { AudiobookshelfClientService, type AbsMediaProgress } from '../src/modules/audiobookshelf/audiobookshelf-client.service';
import { AudiobookshelfSyncService } from '../src/modules/audiobookshelf/audiobookshelf-sync.service';
import { AudiobookshelfRepository } from '../src/modules/audiobookshelf/audiobookshelf.repository';
import { audiobookshelfBookState, audiobookshelfUserSettings } from '../src/modules/audiobookshelf/schema/audiobookshelf.schema';
import { AudiobookService } from '../src/modules/audiobook/audiobook.service';
import { PutAudiobookPlaybackStateDto } from '../src/modules/audiobook/dto/put-audiobook-playback-state.dto';
import { BookRepository } from '../src/modules/book/book.repository';
import { KoreaderRepository } from '../src/modules/koreader/koreader.repository';
import { ReadingSessionService } from '../src/modules/reading-session/reading-session.service';
import { AudiobookshelfReadingAttemptService } from '../src/modules/user-book-status/audiobookshelf-reading-attempt.service';
import { ReadingAttemptService } from '../src/modules/user-book-status/reading-attempt.service';
import { UserService } from '../src/modules/user/user.service';
import { closeE2EContext, createE2EContext, seedLibrary, type E2EContext } from './e2e/app-harness';

const at = (day: string, time = '23:00') => new Date(`${day}T${time}:00.000Z`);

type Read = Partial<typeof schema.readingAttempts.$inferInsert>;

/** A player left running finishes the book, and its reader deletes or shortens what it recorded. */
describe('Finishes nobody made (e2e)', { timeout: 60_000 }, () => {
  let ctx!: E2EContext;
  let sessions!: ReadingSessionService;
  let sync!: AudiobookshelfSyncService;
  let user!: RequestUser;
  let userId!: number;
  let place!: { libraryId: number; libraryFolderId: number };
  let absProgress: AbsMediaProgress[] = [];
  const statusEvents: BookStatusChangedPayload[] = [];
  const pushRequests: number[] = [];

  async function seedBook() {
    const folderPath = `/e2e/false-finish/${randomUUID()}`;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ ...place, folderPath })
      .returning({ id: schema.books.id });
    const file = async (name: string, format: string, sortOrder: number, durationSeconds: number | null) => {
      const [row] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId: book!.id,
          libraryFolderId: place.libraryFolderId,
          absolutePath: `${folderPath}/${name}`,
          relPath: name,
          ino: BigInt(Math.floor(Math.random() * 1_000_000_000)),
          sizeBytes: 1,
          format,
          role: 'content',
          sortOrder,
          durationSeconds,
        })
        .returning({ id: schema.bookFiles.id });
      return row!.id;
    };
    return {
      bookId: book!.id,
      first: await file('01.mp3', 'mp3', 0, 600),
      second: await file('02.mp3', 'mp3', 1, 400),
      epub: await file('book.epub', 'epub', 2, null),
    };
  }

  async function seedRead(bookId: number, read: Read): Promise<number> {
    const [row] = await ctx.db
      .insert(schema.readingAttempts)
      .values({ userId, bookId, origin: 'audiobookshelf', outcome: 'completed', ...read })
      .returning({ id: schema.readingAttempts.id });
    return row!.id;
  }

  async function seedSession(bookId: number, attemptId: number | null, startedAt: Date, endProgress: number | null, minutes = 60): Promise<number> {
    const [row] = await ctx.db
      .insert(schema.readingSessions)
      .values({
        userId,
        bookId,
        attemptId,
        sessionId: `abs:${randomUUID()}`,
        source: 'audiobookshelf',
        sessionType: 'listen',
        startedAt,
        endedAt: new Date(startedAt.getTime() + minutes * 60_000),
        durationSeconds: minutes * 60,
        endProgress,
        progressDelta: endProgress === null ? null : 10,
      })
      .returning({ id: schema.readingSessions.id });
    return row!.id;
  }

  async function seedStatus(bookId: number, status: (typeof schema.userBookStatus.$inferInsert)['status']) {
    await ctx.db.insert(schema.userBookStatus).values({ userId, bookId, status, source: 'manual' });
  }

  const seedAudio = (bookId: number, currentFileId: number, percentage: number, capturedAt: Date) =>
    ctx.db
      .insert(schema.audiobookProgress)
      .values({ userId, bookId, currentFileId, positionSeconds: 400, percentage, capturedAt, updatedAt: capturedAt, revision: 5 });

  /** Read from 1 to 6 October. Awake to 60%, asleep to 80% and then to the end. */
  async function seedNight(read: Read = {}, awake = true) {
    const book = await seedBook();
    const readId = await seedRead(book.bookId, { startedOn: '2026-10-01', endedOn: '2026-10-06', ...read });
    const kept = awake ? await seedSession(book.bookId, readId, at('2026-10-05', '21:00'), 60) : null;
    const asleep = [
      await seedSession(book.bookId, readId, at('2026-10-05', '22:30'), 80),
      await seedSession(book.bookId, readId, at('2026-10-05', '23:30'), 100),
    ];
    await seedStatus(book.bookId, 'read');
    await seedAudio(book.bookId, book.second, 100, at('2026-10-06', '00:30'));
    return { ...book, readId, kept, asleep };
  }

  const liveReads = (bookId: number) =>
    ctx.db
      .select()
      .from(schema.readingAttempts)
      .where(and(eq(schema.readingAttempts.userId, userId), eq(schema.readingAttempts.bookId, bookId), isNull(schema.readingAttempts.deletedAt)))
      .orderBy(asc(schema.readingAttempts.id));

  async function status(bookId: number) {
    const [row] = await ctx.db
      .select()
      .from(schema.userBookStatus)
      .where(and(eq(schema.userBookStatus.userId, userId), eq(schema.userBookStatus.bookId, bookId)));
    return row;
  }

  async function audio(bookId: number) {
    const [row] = await ctx.db
      .select()
      .from(schema.audiobookProgress)
      .where(and(eq(schema.audiobookProgress.userId, userId), eq(schema.audiobookProgress.bookId, bookId)));
    return row!;
  }

  async function linkAbs(bookId: number): Promise<string> {
    const itemId = `item-${randomUUID()}`;
    await ctx.db.insert(audiobookshelfBookState).values({ userId, absLibraryItemId: itemId, bookId });
    return itemId;
  }

  function absItem(itemId: string, change: Partial<AbsMediaProgress>): AbsMediaProgress {
    return {
      id: itemId,
      libraryItemId: itemId,
      episodeId: null,
      mediaItemId: itemId,
      duration: 1000,
      progress: 1,
      currentTime: 1000,
      isFinished: true,
      lastUpdate: at('2026-10-06', '00:30').getTime(),
      startedAt: at('2026-10-01').getTime(),
      finishedAt: at('2026-10-06', '00:30').getTime(),
      ...change,
    };
  }

  async function forceSync(...progress: AbsMediaProgress[]) {
    absProgress = progress;
    const result = await sync.sync(user, { force: true });
    expect(result.failed).toBe(0);
    return result;
  }

  beforeAll(async () => {
    ctx = await createE2EContext();
    // Existing databases keep this column and its rows from the removed alignment builds.
    await ctx.db.execute(sql`alter table reading_progress add column if not exists alignment_projected_at timestamptz`);
    sessions = ctx.app.get(ReadingSessionService, { strict: false });
    sync = ctx.app.get(AudiobookshelfSyncService, { strict: false });
    vi.spyOn(ctx.app.get(AudiobookshelfRepository, { strict: false }), 'findEnabledConfiguredUsers').mockResolvedValue([]);
    vi.spyOn(ctx.app.get(AudiobookshelfClientService, { strict: false }), 'getMe').mockImplementation(() =>
      Promise.resolve({ id: 'abs', username: 'abs', email: null, type: 'user', mediaProgress: absProgress }),
    );
    const events = ctx.app.get(AchievementEventsService, { strict: false });
    events.on(ACHIEVEMENT_EVENT_BOOK_STATUS_CHANGED, (payload: BookStatusChangedPayload) => statusEvents.push(payload));
    events.on(ACHIEVEMENT_EVENT_AUDIO_POSITION_DERIVED, ({ bookId }: { bookId: number }) => pushRequests.push(bookId));
    const [row] = await ctx.db
      .insert(schema.users)
      .values({ username: `false-finish-${randomUUID().slice(0, 8)}`, name: 'Asleep', passwordHash: 'unused', isSuperuser: true })
      .returning({ id: schema.users.id });
    userId = row!.id;
    user = (await ctx.app.get(UserService, { strict: false }).findByIdWithPermissions(userId)) as RequestUser;
    place = await seedLibrary(ctx.db, { rootPath: `/e2e/false-finish-${randomUUID()}`, mode: 'book_per_folder' });
    await ctx.db.insert(audiobookshelfUserSettings).values({
      userId,
      serverUrl: 'http://abs.invalid',
      apiToken: 'test',
      syncSessions: false,
      initialReconcileCompletedAt: new Date(),
    });
  }, 90_000);

  beforeEach(() => {
    statusEvents.length = 0;
    pushRequests.length = 0;
  });

  afterAll(async () => {
    if (!ctx) return;
    vi.restoreAllMocks();
    if (userId) await ctx.db.delete(schema.users).where(eq(schema.users.id, userId));
    await closeE2EContext(ctx);
  });

  it('reopens the read and takes the position back when the sessions are deleted together', async () => {
    const night = await seedNight();

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect(await liveReads(night.bookId)).toEqual([
      expect.objectContaining({ id: night.readId, outcome: null, endedOn: null, startedOn: '2026-10-01' }),
    ]);
    expect(await status(night.bookId)).toMatchObject({ status: 'reading', finishedAt: null });
    expect(await audio(night.bookId)).toMatchObject({ percentage: 60, currentFileId: night.second, positionSeconds: 0, revision: 6 });
    expect(statusEvents).toEqual([{ userId, bookId: night.bookId, newStatus: 'reading', previousStatus: 'read' }]);
    expect(pushRequests).toEqual([night.bookId]);
  });

  it('reopens it on the delete that takes the last session at the end, one at a time', async () => {
    const night = await seedNight();

    await sessions.deleteSessions(night.bookId, [night.asleep[0]!], user);
    expect((await status(night.bookId))!.status).toBe('read');
    await sessions.deleteSessions(night.bookId, [night.asleep[1]!], user);

    expect((await status(night.bookId))!.status).toBe('reading');
    expect((await audio(night.bookId)).percentage).toBe(60);
  });

  it('keeps the finish while another session of the read still reaches the end', async () => {
    const night = await seedNight();
    await seedSession(night.bookId, night.readId, at('2026-10-06', '09:00'), 100);

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect((await status(night.bookId))!.status).toBe('read');
    expect((await audio(night.bookId)).percentage).toBe(100);
  });

  it('reopens a read whose session is changed to end earlier, but not one only made shorter', async () => {
    const night = await seedNight();
    const last = night.asleep[1]!;

    await sessions.updateSession(night.bookId, last, { durationSeconds: 60 }, user);
    expect((await status(night.bookId))!.status).toBe('read');
    await sessions.updateSession(night.bookId, last, { endProgress: 85 }, user);

    expect((await status(night.bookId))!.status).toBe('reading');
    expect(await audio(night.bookId)).toMatchObject({ percentage: 85, currentFileId: night.second, positionSeconds: 250 });
  });

  it('leaves the finish alone when a session only moves', async () => {
    const night = await seedNight();

    await sessions.moveSessions(night.bookId, { sessionIds: [night.asleep[1]!], startedAt: '2026-10-05T23:40:00.000Z' }, user);

    expect((await status(night.bookId))!.status).toBe('read');
  });

  it('is a reread again when an earlier read was finished', async () => {
    const night = await seedNight();
    await seedRead(night.bookId, { startedOn: '2025-01-01', endedOn: '2025-02-01', origin: 'manual' });

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect((await status(night.bookId))!.status).toBe('rereading');
  });

  it('joins a read already restarted, the same day too, and leaves a position that moved on', async () => {
    const night = await seedNight();
    // Two reads share 6 October, so a session of that day has no read of its own.
    await ctx.db.update(schema.readingSessions).set({ attemptId: null }).where(eq(schema.readingSessions.id, night.asleep[1]!));
    const second = await seedRead(night.bookId, { startedOn: '2026-10-06', outcome: null });
    const morning = await seedSession(night.bookId, second, at('2026-10-06', '08:00'), 65);
    await ctx.db.update(schema.userBookStatus).set({ status: 'rereading' }).where(eq(schema.userBookStatus.bookId, night.bookId));
    await ctx.db.update(schema.audiobookProgress).set({ percentage: 65 }).where(eq(schema.audiobookProgress.bookId, night.bookId));

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ id: second, outcome: null, startedOn: '2026-10-01' })]);
    expect((await status(night.bookId))!.status).toBe('reading');
    const left = await ctx.db.select().from(schema.readingSessions).where(eq(schema.readingSessions.bookId, night.bookId));
    expect(left.map(({ id, attemptId }) => [id, attemptId]).sort()).toEqual([
      [night.kept, second],
      [morning, second],
    ]);
    expect(await audio(night.bookId)).toMatchObject({ percentage: 65, revision: 5 });
  });

  it('removes a finished read with nothing left in it, back to unread or to the finish before it', async () => {
    const only = await seedNight({}, false);
    await sessions.deleteSessions(only.bookId, only.asleep, user);
    expect(await liveReads(only.bookId)).toEqual([]);
    expect(await status(only.bookId)).toMatchObject({ status: 'unread', startedAt: null, finishedAt: null });

    const again = await seedNight({}, false);
    const earlier = await seedRead(again.bookId, { startedOn: '2025-01-01', endedOn: '2025-02-01' });
    statusEvents.length = 0;
    await sessions.deleteSessions(again.bookId, again.asleep, user);
    expect((await liveReads(again.bookId)).map(({ id }) => id)).toEqual([earlier]);
    expect(await status(again.bookId)).toMatchObject({ status: 'read', finishedAt: new Date('2025-02-01T00:00:00.000Z') });
    expect(statusEvents).toEqual([]);
  });

  it('removes an open read once all its sessions are deleted, its unlinked first one included', async () => {
    const { bookId } = await seedBook();
    const readId = await seedRead(bookId, { startedOn: '2026-10-05', startInferred: true, outcome: null, origin: 'bookorbit' });
    const opener = await seedSession(bookId, null, at('2026-10-05', '10:00'), 10);
    const next = await seedSession(bookId, readId, at('2026-10-06', '10:00'), 20);
    await seedStatus(bookId, 'reading');

    await sessions.deleteSessions(bookId, [next], user);
    expect((await status(bookId))!.status).toBe('reading');
    await sessions.deleteSessions(bookId, [opener], user);

    expect(await liveReads(bookId)).toEqual([]);
    expect((await status(bookId))!.status).toBe('unread');
  });

  it.each<[string, Read]>([
    ['entered by hand', { origin: 'manual' }],
    ['brought by Hardcover', { origin: 'hardcover' }],
    ['closed before the session began', { updatedAt: at('2026-10-05', '20:00') }],
    ['finished on another day', { endedOn: '2026-10-09' }],
  ])('leaves a finish %s', async (_name, read) => {
    const night = await seedNight(read);

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ id: night.readId, outcome: 'completed' })]);
    expect((await status(night.bookId))!.status).toBe('read');
    // The place follows the sessions all the same.
    expect((await audio(night.bookId)).percentage).toBe(60);
  });

  it.each<[string, 'on_hold' | 'reading', Read]>([
    ['on hold', 'on_hold', {}],
    ['set to Reading by hand before that night', 'reading', { origin: 'manual', createdAt: at('2026-10-05', '20:00') }],
  ])('changes nothing for a book %s', async (_name, current, read) => {
    const night = await seedNight();
    const open = await seedRead(night.bookId, { startedOn: '2026-10-07', outcome: null, ...read });
    await ctx.db.update(schema.userBookStatus).set({ status: current }).where(eq(schema.userBookStatus.bookId, night.bookId));

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect((await liveReads(night.bookId)).map(({ id }) => id)).toEqual([night.readId, open]);
    expect((await status(night.bookId))!.status).toBe(current);
  });

  it('takes back the finish before a reread the app opened by hand, and the place it restarted from', async () => {
    const night = await seedNight();
    // Playing a finished book again asks for the reread, which is stored as one stated by hand.
    const restart = await seedRead(night.bookId, { startedOn: '2026-10-06', outcome: null, origin: 'manual', startInferred: false });
    const morning = await seedSession(night.bookId, restart, at('2026-10-06', '08:00'), 9);
    await ctx.db.update(schema.userBookStatus).set({ status: 'rereading' }).where(eq(schema.userBookStatus.bookId, night.bookId));
    await ctx.db
      .update(schema.audiobookProgress)
      .set({ percentage: 9, capturedAt: at('2026-10-06', '09:00') })
      .where(eq(schema.audiobookProgress.bookId, night.bookId));

    await sessions.deleteSessions(night.bookId, [morning], user);
    // The restart goes with its only listening, and the book is as that night left it.
    expect((await liveReads(night.bookId)).map(({ id }) => id)).toEqual([night.readId]);
    expect((await status(night.bookId))!.status).toBe('read');
    expect(await audio(night.bookId)).toMatchObject({ percentage: 100, revision: 6 });
    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ id: night.readId, outcome: null, startedOn: '2026-10-01' })]);
    expect((await status(night.bookId))!.status).toBe('reading');
    expect(await audio(night.bookId)).toMatchObject({ percentage: 60, revision: 7 });
  });

  it('takes the place of listening minutes old, once the finish before it is deleted too', async () => {
    const night = await seedNight();
    // A rated restart stays when its listening goes, so nothing can be put at the end under it.
    const restart = await seedRead(night.bookId, { startedOn: '2026-10-06', outcome: null, origin: 'manual', startInferred: false, rating: 4 });
    // Deleted while the finish still stands, so nothing moves then: its place is a minute old, not a player's.
    const began = new Date(Date.now() - 2 * 60_000);
    const justNow = await seedSession(night.bookId, restart, began, 9, 1);
    await ctx.db.update(schema.userBookStatus).set({ status: 'rereading' }).where(eq(schema.userBookStatus.bookId, night.bookId));
    await ctx.db
      .update(schema.audiobookProgress)
      .set({ percentage: 9, capturedAt: new Date(began.getTime() + 60_000) })
      .where(eq(schema.audiobookProgress.bookId, night.bookId));

    await sessions.deleteSessions(night.bookId, [justNow], user);
    expect(await audio(night.bookId)).toMatchObject({ percentage: 9, revision: 5 });
    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect((await status(night.bookId))!.status).toBe('reading');
    expect(await audio(night.bookId)).toMatchObject({ percentage: 60, revision: 6 });
  });

  /** A finished book played again weeks later: the app asked for the reread and listened to 5% and then 9%. */
  async function seedReplay() {
    const night = await seedNight();
    const restart = await seedRead(night.bookId, { startedOn: '2026-10-20', outcome: null, origin: 'manual', startInferred: false });
    const replay = [
      await seedSession(night.bookId, restart, at('2026-10-20', '08:00'), 5, 30),
      await seedSession(night.bookId, restart, at('2026-10-20', '09:00'), 9, 30),
    ];
    await ctx.db.update(schema.userBookStatus).set({ status: 'rereading' }).where(eq(schema.userBookStatus.bookId, night.bookId));
    await ctx.db
      .update(schema.audiobookProgress)
      .set({ percentage: 9, capturedAt: at('2026-10-20', '09:30') })
      .where(eq(schema.audiobookProgress.bookId, night.bookId));
    return { ...night, restart, replay };
  }

  it('puts a finished book back as it was once the listening that restarted it is deleted', async () => {
    const book = await seedReplay();

    await sessions.deleteSessions(book.bookId, book.replay, user);

    expect(await liveReads(book.bookId)).toEqual([expect.objectContaining({ id: book.readId, outcome: 'completed', endedOn: '2026-10-06' })]);
    expect(await status(book.bookId)).toMatchObject({ status: 'read', finishedAt: new Date('2026-10-06T00:00:00.000Z') });
    expect(await audio(book.bookId)).toMatchObject({ percentage: 100, revision: 6 });
    // It was finished on 6 October, not now.
    expect(statusEvents).toEqual([]);
  });

  it('keeps the restart while listening is left in it, and takes it with the last of that listening', async () => {
    const book = await seedReplay();

    await sessions.deleteSessions(book.bookId, [book.replay[1]!], user);
    expect(await liveReads(book.bookId)).toHaveLength(2);
    expect((await status(book.bookId))!.status).toBe('rereading');
    expect(await audio(book.bookId)).toMatchObject({ percentage: 5, revision: 6 });
    await sessions.deleteSessions(book.bookId, [book.replay[0]!], user);

    expect((await liveReads(book.bookId)).map(({ id }) => id)).toEqual([book.readId]);
    expect((await status(book.bookId))!.status).toBe('read');
    expect(await audio(book.bookId)).toMatchObject({ percentage: 100, revision: 7 });
  });

  it('takes the restart with its listening deleted oldest first, and one whose listening was filed under no read', async () => {
    const book = await seedReplay();
    await sessions.deleteSessions(book.bookId, [book.replay[0]!], user);
    expect((await status(book.bookId))!.status).toBe('rereading');
    await sessions.deleteSessions(book.bookId, [book.replay[1]!], user);
    expect((await liveReads(book.bookId)).map(({ id }) => id)).toEqual([book.readId]);
    expect(await audio(book.bookId)).toMatchObject({ percentage: 100, revision: 6 });

    const unlinked = await seedReplay();
    await ctx.db.update(schema.readingSessions).set({ attemptId: null }).where(inArray(schema.readingSessions.id, unlinked.replay));
    await sessions.deleteSessions(unlinked.bookId, unlinked.replay, user);
    expect((await liveReads(unlinked.bookId)).map(({ id }) => id)).toEqual([unlinked.readId]);
    expect((await status(unlinked.bookId))!.status).toBe('read');
    expect(await audio(unlinked.bookId)).toMatchObject({ percentage: 100, revision: 6 });
  });

  it('stays finished, with no new read, when a player then saves at the end and uploads listening that ends there', async () => {
    const book = await seedReplay();
    await sessions.deleteSessions(book.bookId, book.replay, user);
    const player = ctx.app.get(AudiobookService, { strict: false });
    const { assets, revision: manifestRevision } = await player.getManifest(book.bookId, user);
    const { revision: baseRevision } = await audio(book.bookId);
    statusEvents.length = 0;

    const save = { assetId: assets[1]!.assetId, positionMs: 399_000, capturedAt: new Date().toISOString(), operationId: randomUUID() };
    await player.putPlaybackState(book.bookId, { ...save, baseRevision, manifestRevision }, user);
    await sessions.save(
      book.second,
      {
        sessionId: randomUUID(),
        startedAt: new Date(Date.now() - 120_000).toISOString(),
        endedAt: new Date().toISOString(),
        durationSeconds: 60,
        endProgress: 100,
      },
      user,
    );

    expect(await liveReads(book.bookId)).toEqual([expect.objectContaining({ id: book.readId, outcome: 'completed', endedOn: '2026-10-06' })]);
    expect(await status(book.bookId)).toMatchObject({ status: 'read', finishedAt: new Date('2026-10-06T00:00:00.000Z') });
    expect(statusEvents).toEqual([]);
  });

  it('does not take the push of a place that fell back on a finished book for a reread', async () => {
    // Finished by hand, so the finish stands when the listening at its end goes, and only the place falls back.
    const night = await seedNight({ origin: 'manual', startInferred: false });
    const itemId = await linkAbs(night.bookId);
    await sessions.deleteSessions(night.bookId, night.asleep, user);
    expect((await status(night.bookId))!.status).toBe('read');
    expect(await audio(night.bookId)).toMatchObject({ percentage: 60, revision: 6 });
    const playing = { isFinished: false, finishedAt: null, progress: 0.6, currentTime: 600 };

    const pushedAt = Date.now() + 60_000;
    await ctx.app.get(AudiobookshelfRepository, { strict: false }).completePositionPush(userId, itemId, night.bookId, new Date(), pushedAt);
    await forceSync(absItem(itemId, { ...playing, lastUpdate: pushedAt }));

    expect((await status(night.bookId))!.status).toBe('read');
    expect((await liveReads(night.bookId)).map(({ id }) => id)).toEqual([night.readId]);
  });

  // Hardcover sync links every read of a matched book about a second after its status changes.
  const linked = () => ({ externalProvider: 'hardcover', externalId: String(Math.floor(Math.random() * 1_000_000_000)) });
  const link = (readId: number, to = linked()) => ctx.db.update(schema.readingAttempts).set(to).where(eq(schema.readingAttempts.id, readId));

  it('puts a book synced to Hardcover back too, and an import from there does not bring the restart back', async () => {
    const book = await seedReplay();
    const restartLink = linked();
    await link(book.readId);
    await link(book.restart, restartLink);

    await sessions.deleteSessions(book.bookId, book.replay, user);

    expect((await liveReads(book.bookId)).map(({ id }) => id)).toEqual([book.readId]);
    expect((await status(book.bookId))!.status).toBe('read');
    expect(await audio(book.bookId)).toMatchObject({ percentage: 100, revision: 6 });

    // Hardcover still lists the read it was sent. Its link stays on the removed one, which keeps it removed.
    await ctx.app
      .get(ReadingAttemptService, { strict: false })
      .importExternalRead(userId, book.bookId, { provider: 'hardcover', externalId: restartLink.externalId, startedOn: '2026-10-20', endedOn: null });
    expect((await liveReads(book.bookId)).map(({ id }) => id)).toEqual([book.readId]);
    expect((await status(book.bookId))!.status).toBe('read');
  });

  it('takes back a finish nobody made on a book synced to Hardcover, alone and under its restart', async () => {
    const night = await seedNight(linked());
    await sessions.deleteSessions(night.bookId, night.asleep, user);
    expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ id: night.readId, outcome: null, externalProvider: 'hardcover' })]);
    expect((await status(night.bookId))!.status).toBe('reading');
    expect(await audio(night.bookId)).toMatchObject({ percentage: 60, revision: 6 });

    const again = await seedNight(linked());
    const restartLink = linked();
    const restart = await seedRead(again.bookId, { startedOn: '2026-10-06', outcome: null, origin: 'manual', startInferred: false, ...restartLink });
    const morning = await seedSession(again.bookId, restart, at('2026-10-06', '08:00'), 9);
    await ctx.db.update(schema.userBookStatus).set({ status: 'rereading' }).where(eq(schema.userBookStatus.bookId, again.bookId));
    await ctx.db
      .update(schema.audiobookProgress)
      .set({ percentage: 9, capturedAt: at('2026-10-06', '09:00') })
      .where(eq(schema.audiobookProgress.bookId, again.bookId));

    await sessions.deleteSessions(again.bookId, [morning, ...again.asleep], user);

    // One read is left, open from the first start, under the link the restart was given.
    expect(await liveReads(again.bookId)).toEqual([
      expect.objectContaining({ id: restart, outcome: null, startedOn: '2026-10-01', externalId: restartLink.externalId }),
    ]);
    expect((await status(again.bookId))!.status).toBe('reading');
    expect(await audio(again.bookId)).toMatchObject({ percentage: 60, revision: 6 });
  });

  it('keeps a restart its reader rated, and puts no place at the end under it', async () => {
    const book = await seedReplay();
    await ctx.db.update(schema.readingAttempts).set({ rating: 4 }).where(eq(schema.readingAttempts.id, book.restart));

    await sessions.deleteSessions(book.bookId, book.replay, user);

    expect(await liveReads(book.bookId)).toHaveLength(2);
    expect((await status(book.bookId))!.status).toBe('rereading');
    expect(await audio(book.bookId)).toMatchObject({ percentage: 9, revision: 5 });
  });

  it('keeps a read opened by hand when its last session is deleted', async () => {
    const { bookId } = await seedBook();
    const readId = await seedRead(bookId, { startedOn: '2026-10-05', outcome: null, origin: 'manual' });
    const only = await seedSession(bookId, readId, at('2026-10-05', '10:00'), 100);
    await seedStatus(bookId, 'reading');

    await sessions.deleteSessions(bookId, [only], user);

    expect((await liveReads(bookId)).map(({ id }) => id)).toEqual([readId]);
    expect((await status(bookId))!.status).toBe('reading');
  });

  it('opens the ebook by percentage, and leaves one that stood at the end before that night', async () => {
    const night = await seedNight();
    const other = await seedNight();
    const end = at('2026-10-06', '00:30');
    const row = { userId, percentage: 100, cfi: 'epubcfi(/6/99)', koreaderProgress: '/body/end', koboLocationValue: 'kobo.9.9' };
    await ctx.db.insert(schema.readingProgress).values([
      { ...row, bookFileId: night.epub, updatedAt: end, lastReadAt: end, textUpdatedAt: end },
      { ...row, bookFileId: other.epub, updatedAt: at('2026-09-01'), lastReadAt: at('2026-09-01') },
    ]);

    await sessions.deleteSessions(night.bookId, night.asleep, user);
    await sessions.deleteSessions(other.bookId, other.asleep, user);

    const stored = async (fileId: number) =>
      (await ctx.db.select().from(schema.readingProgress).where(eq(schema.readingProgress.bookFileId, fileId)))[0]!;
    const moved = await stored(night.epub);
    expect(moved).toMatchObject({ percentage: 60, cfi: null, koreaderProgress: null, koboLocationValue: null, lastReadAt: end });
    expect(moved.updatedAt.getTime()).toBeGreaterThan(end.getTime());
    expect(await stored(other.epub)).toMatchObject({ percentage: 100, cfi: 'epubcfi(/6/99)' });
  });

  it('moves a percentage the reading alignment wrote and keeps the place beside it', async () => {
    const night = await seedNight();
    await ctx.db.insert(schema.readingProgress).values({
      userId,
      bookFileId: night.epub,
      percentage: 100,
      cfi: 'epubcfi(/6/8)',
      updatedAt: at('2026-10-02'),
      lastReadAt: at('2026-10-02'),
    });
    await ctx.db.execute(
      sql`update reading_progress set alignment_projected_at = ${at('2026-10-06', '00:30').toISOString()}::timestamptz where book_file_id = ${night.epub}`,
    );

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    const [row] = await ctx.db.select().from(schema.readingProgress).where(eq(schema.readingProgress.bookFileId, night.epub));
    expect(row).toMatchObject({ percentage: 60, cfi: 'epubcfi(/6/8)', updatedAt: at('2026-10-02'), lastReadAt: at('2026-10-02') });
  });

  it('ignores the old Audiobookshelf finish on a forced sync, then takes a new one', async () => {
    const night = await seedNight();
    const itemId = await linkAbs(night.bookId);
    await sessions.deleteSessions(night.bookId, night.asleep, user);

    // A player still at the end moves the update time without finishing again.
    for (const lastUpdate of [at('2026-10-06', '00:30').getTime(), Date.now() + 60_000]) {
      await forceSync(absItem(itemId, { lastUpdate }));
      expect((await status(night.bookId))!.status).toBe('reading');
      expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ id: night.readId, outcome: null })]);
      expect((await audio(night.bookId)).percentage).toBe(60);
    }

    const finishedAt = Date.now() + 120_000;
    await forceSync(absItem(itemId, { lastUpdate: finishedAt, finishedAt }));
    expect((await status(night.bookId))!.status).toBe('read');
    expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ id: night.readId, outcome: 'completed' })]);
  });

  it('does not take its own position push for new listening, and opens a read for real listening', async () => {
    const { bookId } = await seedBook();
    const readId = await seedRead(bookId, { startedOn: '2026-10-05', outcome: null });
    const only = await seedSession(bookId, readId, at('2026-10-05', '10:00'), 30);
    await seedStatus(bookId, 'reading');
    const itemId = await linkAbs(bookId);
    await sessions.deleteSessions(bookId, [only], user);
    const playing = { isFinished: false, finishedAt: null, progress: 0.3, currentTime: 300 };

    await forceSync(absItem(itemId, { ...playing, lastUpdate: at('2026-10-05', '11:00').getTime() }));
    expect((await status(bookId))!.status).toBe('unread');

    const pushedAt = Date.now() + 60_000;
    await ctx.app.get(AudiobookshelfRepository, { strict: false }).completePositionPush(userId, itemId, bookId, new Date(), pushedAt);
    await forceSync(absItem(itemId, { ...playing, lastUpdate: pushedAt }));
    expect((await status(bookId))!.status).toBe('unread');
    expect(await liveReads(bookId)).toEqual([]);

    await forceSync(absItem(itemId, { ...playing, lastUpdate: pushedAt + 60_000 }));
    expect((await status(bookId))!.status).toBe('reading');
    expect(await liveReads(bookId)).toEqual([expect.objectContaining({ origin: 'audiobookshelf', outcome: null })]);
  });

  it('leaves the marker of an item with nothing undone empty when a position is pushed', async () => {
    const { bookId } = await seedBook();
    const itemId = await linkAbs(bookId);
    const repo = ctx.app.get(AudiobookshelfRepository, { strict: false });

    await repo.completePositionPush(userId, itemId, bookId, new Date(), 424242);

    expect(await repo.findReadUndoneAt(userId, itemId)).toBeNull();
  });

  it('tells an open read folded into the one after it from one its reader deleted', async () => {
    const attempts = ctx.app.get(ReadingAttemptService, { strict: false });
    const imports = ctx.app.get(AudiobookshelfReadingAttemptService, { strict: false });
    const input = { origin: 'audiobookshelf' as const, startedOn: '2026-11-01', endedOn: null, occurredOn: '2026-11-02' };

    const merged = (await seedBook()).bookId;
    const open = await seedRead(merged, { startedOn: '2026-10-01', outcome: null });
    const finished = await seedRead(merged, { startedOn: '2026-10-03', endedOn: '2026-10-05' });
    await seedStatus(merged, 'read');
    await attempts.mergeWithPrevious(userId, merged, finished, open);
    await imports.importUnlinkedRead(userId, merged, input);
    expect((await liveReads(merged)).map(({ outcome, startedOn }) => [outcome, startedOn])).toEqual([
      ['completed', '2026-10-01'],
      [null, '2026-11-01'],
    ]);

    const deleted = (await seedBook()).bookId;
    const unwanted = await seedRead(deleted, { startedOn: '2026-10-05', outcome: null });
    await seedRead(deleted, { startedOn: '2026-10-01', endedOn: '2026-10-05' });
    await seedStatus(deleted, 'read');
    await attempts.delete(userId, deleted, unwanted);
    await imports.importUnlinkedRead(userId, deleted, input);
    expect(await liveReads(deleted)).toHaveLength(1);
  });

  /** A night that ended on 6 October and a restart at 08:00 that day, whose rows are as old as they say. */
  async function seedSameDayRestart(read: Read = {}) {
    const book = await seedBook();
    const readId = await seedRead(book.bookId, { startedOn: '2026-10-01', endedOn: '2026-10-06', updatedAt: at('2026-10-06', '01:05'), ...read });
    const open = await seedRead(book.bookId, { startedOn: '2026-10-06', startInferred: true, outcome: null, createdAt: at('2026-10-06', '08:05') });
    await seedStatus(book.bookId, 'rereading');
    await seedAudio(book.bookId, book.second, 100, at('2026-10-06', '01:00'));
    return { ...book, readId, open };
  }

  async function ingest(bookId: number, startedAt: Date, endProgress: number): Promise<number> {
    const sessionId = `abs:${randomUUID()}`;
    await ctx.app.get(AudiobookshelfRepository, { strict: false }).ingestSessions(userId, 'UTC', [
      {
        sessionId,
        bookId,
        bookFileId: null,
        libraryId: place.libraryId,
        startedAt,
        endedAt: new Date(startedAt.getTime() + 55 * 60_000),
        durationSeconds: 3300,
        endProgress,
      },
    ]);
    const [row] = await ctx.db.select().from(schema.readingSessions).where(eq(schema.readingSessions.sessionId, sessionId));
    return row!.id;
  }

  const readOf = async (id: number) =>
    (await ctx.db.select().from(schema.readingSessions).where(eq(schema.readingSessions.id, id)))[0]?.attemptId ?? null;

  it('takes back a finish whose session Audiobookshelf filed under the same day restart', async () => {
    const day = await seedSameDayRestart();
    await ingest(day.bookId, at('2026-10-05', '22:00'), 60);
    const asleep = await ingest(day.bookId, at('2026-10-06', '00:05'), 100);
    expect(await readOf(asleep)).toBe(day.open);

    await sessions.deleteSessions(day.bookId, [asleep], user);

    expect(await liveReads(day.bookId)).toEqual([expect.objectContaining({ id: day.open, outcome: null, startedOn: '2026-10-01' })]);
    expect((await status(day.bookId))!.status).toBe('reading');
    expect((await audio(day.bookId)).percentage).toBe(60);
  });

  it('takes it back too when the deletion moves the start of the restart to a later day', async () => {
    const day = await seedSameDayRestart();
    await ingest(day.bookId, at('2026-10-05', '22:00'), 60);
    const asleep = await ingest(day.bookId, at('2026-10-06', '00:05'), 100);
    await ingest(day.bookId, at('2026-10-08', '08:00'), 65);

    await sessions.deleteSessions(day.bookId, [asleep], user);

    expect(await liveReads(day.bookId)).toEqual([expect.objectContaining({ id: day.open, startedOn: '2026-10-01' })]);
  });

  it('keeps the finish while a session filed under the restart still reached the end before it', async () => {
    const day = await seedSameDayRestart();
    await ingest(day.bookId, at('2026-10-06', '00:01'), 100);
    const other = await ingest(day.bookId, at('2026-10-06', '00:05'), 100);

    await sessions.deleteSessions(day.bookId, [other], user);

    expect(await liveReads(day.bookId)).toHaveLength(2);
  });

  it('does not let a session of an ordinary reread take back the finish before it', async () => {
    // The status was rebuilt later that day, so the finished read looks newer than the session too.
    const day = await seedSameDayRestart({ updatedAt: at('2026-10-06', '23:59') });
    await ingest(day.bookId, at('2026-10-06', '10:00'), 20);
    const late = await ingest(day.bookId, at('2026-10-06', '20:00'), 99);

    await sessions.deleteSessions(day.bookId, [late], user);

    expect((await liveReads(day.bookId)).map(({ id }) => id)).toEqual([day.readId, day.open]);
    expect((await audio(day.bookId)).percentage).toBe(100);
  });

  it('removes a restart whose only session, unlinked for the shared day, is deleted', async () => {
    const day = await seedSameDayRestart();
    const morning = await seedSession(day.bookId, null, at('2026-10-06', '08:00'), 5);

    await sessions.deleteSessions(day.bookId, [morning], user);

    expect((await liveReads(day.bookId)).map(({ id }) => id)).toEqual([day.readId]);
    expect((await status(day.bookId))!.status).toBe('read');
  });

  const ebook = async (fileId: number) =>
    (await ctx.db.select().from(schema.readingProgress).where(eq(schema.readingProgress.bookFileId, fileId)))[0]!;

  const projectEnd = async (fileId: number, percentage: number, projectedAt: Date) => {
    const stamp = projectedAt.toISOString();
    await ctx.db.execute(
      sql`insert into reading_progress (user_id, book_file_id, percentage, updated_at, last_read_at, alignment_projected_at)
        values (${userId}, ${fileId}, ${percentage}, ${stamp}::timestamptz, ${stamp}::timestamptz, ${stamp}::timestamptz)
        on conflict (book_file_id, user_id) do update set percentage = excluded.percentage, alignment_projected_at = excluded.alignment_projected_at`,
    );
  };

  it.each([
    ['last one first', [1, 0]],
    ['first one first', [0, 1]],
  ])('ends where the last session left ended when they go one at a time, %s', async (_name, order) => {
    const night = await seedNight();
    const projected = await seedNight();
    const end = at('2026-10-06', '00:30');
    await ctx.db.insert(schema.readingProgress).values([
      { userId, bookFileId: night.epub, percentage: 100, cfi: 'epubcfi(/6/99)', updatedAt: end, lastReadAt: end, textUpdatedAt: end },
      { userId, bookFileId: projected.epub, percentage: 100, cfi: 'epubcfi(/6/8)', updatedAt: at('2026-10-02'), lastReadAt: at('2026-10-02') },
    ]);
    await ctx.db.execute(
      sql`update reading_progress set alignment_projected_at = ${end.toISOString()}::timestamptz where book_file_id = ${projected.epub}`,
    );

    for (const index of order) {
      await sessions.deleteSessions(night.bookId, [night.asleep[index]!], user);
      await sessions.deleteSessions(projected.bookId, [projected.asleep[index]!], user);
    }

    expect(await audio(night.bookId)).toMatchObject({ percentage: 60, positionSeconds: 0 });
    expect((await ebook(night.epub)).percentage).toBe(60);
    expect(await ebook(projected.epub)).toMatchObject({ percentage: 60, cfi: 'epubcfi(/6/8)' });
    expect(pushRequests.at(-1)).toBe(projected.bookId);
  });

  it.each<[string, (night: Awaited<ReturnType<typeof seedNight>>) => Promise<unknown>]>([
    [
      'a player',
      async (night) => {
        await ctx.app.get(BookRepository, { strict: false }).upsertAudioProgress(userId, night.bookId, night.second, 200, 80);
        await ctx.app.get(BookRepository, { strict: false }).upsertProgress(userId, night.epub, null, null, 80);
      },
    ],
    [
      'an Audiobookshelf pull and KOReader',
      async (night) => {
        const { revision } = await audio(night.bookId);
        const abs = ctx.app.get(AudiobookshelfRepository, { strict: false });
        expect(await abs.upsertAudioProgressGuarded(userId, night.bookId, night.second, 200, 80, revision, new Date())).toBeDefined();
        await ctx.app
          .get(KoreaderRepository, { strict: false })
          .upsertReadingProgress({ bookFileId: night.epub, userId, percentage: 80, readAt: at('2026-10-05', '23:20') });
      },
    ],
  ])('leaves a position saved by %s since', async (_name, save) => {
    const night = await seedNight();
    const end = at('2026-10-06', '00:30');
    await ctx.db
      .insert(schema.readingProgress)
      .values({ userId, bookFileId: night.epub, percentage: 100, updatedAt: end, lastReadAt: end, textUpdatedAt: end });
    await sessions.deleteSessions(night.bookId, [night.asleep[1]!], user);
    expect((await audio(night.bookId)).percentage).toBe(80);
    expect((await ebook(night.epub)).percentage).toBe(80);
    await save(night);

    await sessions.deleteSessions(night.bookId, [night.asleep[0]!], user);

    expect((await audio(night.bookId)).percentage).toBe(80);
    expect((await ebook(night.epub)).percentage).toBe(80);
  });

  it.each([
    ['together', [[0, 1]]],
    ['one at a time', [[1], [0]]],
  ])('keeps a place saved during the night when the alignment wrote the end after it, deleted %s', async (_name, groups) => {
    const night = await seedNight();
    const fresh = await seedNight();
    const saved = at('2026-10-05', '23:45');
    await ctx.db
      .insert(schema.readingProgress)
      .values({ userId, bookFileId: night.epub, percentage: 30, cfi: 'epubcfi(/6/8)', updatedAt: saved, lastReadAt: saved, textUpdatedAt: saved });
    for (const { epub } of [night, fresh]) {
      await projectEnd(epub, 100, at('2026-10-06', '00:30'));
    }

    for (const group of groups) {
      for (const { bookId, asleep } of [night, fresh]) {
        await sessions.deleteSessions(
          bookId,
          group.map((index) => asleep[index]!),
          user,
        );
      }
    }

    expect(await ebook(night.epub)).toMatchObject({
      percentage: 60,
      cfi: 'epubcfi(/6/8)',
      updatedAt: saved,
      lastReadAt: saved,
      textUpdatedAt: saved,
    });
    expect((await ebook(fresh.epub)).percentage).toBe(60);
  });

  it('leaves an ebook percentage the alignment wrote after the undo', async () => {
    const night = await seedNight();
    const end = at('2026-10-06', '00:30');
    await ctx.db
      .insert(schema.readingProgress)
      .values({ userId, bookFileId: night.epub, percentage: 100, updatedAt: end, lastReadAt: end, textUpdatedAt: end });
    await sessions.deleteSessions(night.bookId, [night.asleep[1]!], user);
    expect((await ebook(night.epub)).percentage).toBe(80);
    const since = new Date(Date.now() + 1000);
    await ctx.app.get(BookRepository, { strict: false }).upsertAudioProgress(userId, night.bookId, night.second, 250, 85, since);
    await projectEnd(night.epub, 85, since);

    await sessions.deleteSessions(night.bookId, [night.asleep[0]!], user);

    expect((await ebook(night.epub)).percentage).toBe(85);
    expect((await audio(night.bookId)).percentage).toBe(85);
  });

  it('marks the position with an operation id no player can send', async () => {
    const night = await seedNight();
    await sessions.deleteSessions(night.bookId, night.asleep, user);
    const { operationId } = await audio(night.bookId);
    expect(operationId).not.toBeNull();
    const refused = async (id: string) => {
      const body = {
        assetId: `aud_${randomUUID()}`,
        positionMs: 0,
        capturedAt: new Date().toISOString(),
        operationId: id,
        baseRevision: 6,
        manifestRevision: 'a'.repeat(64),
      };
      return (await validate(plainToInstance(PutAudiobookPlaybackStateDto, body))).map(({ property }) => property);
    };

    expect(await refused(randomUUID())).toEqual([]);
    expect(await refused(operationId!)).toEqual(['operationId']);
  });

  it('takes back only one finish for one session when the read it finished has others', async () => {
    const book = await seedBook();
    const real = await seedRead(book.bookId, { startedOn: '2026-10-01', endedOn: '2026-10-06', updatedAt: at('2026-10-06', '01:05') });
    const again = await seedRead(book.bookId, { startedOn: '2026-10-06', endedOn: '2026-10-06', updatedAt: at('2026-10-06', '05:05') });
    const open = await seedRead(book.bookId, { startedOn: '2026-10-06', outcome: null, createdAt: at('2026-10-06', '08:05') });
    await seedStatus(book.bookId, 'rereading');
    await seedSession(book.bookId, real, at('2026-10-05', '21:00'), 60);
    await seedSession(book.bookId, again, at('2026-10-06', '03:00'), 20);
    const asleep = await seedSession(book.bookId, open, at('2026-10-06', '00:30'), 100);

    await sessions.deleteSessions(book.bookId, [asleep], user);

    expect((await liveReads(book.bookId)).map(({ id, outcome }) => [id, outcome])).toEqual([
      [real, 'completed'],
      [open, null],
    ]);
  });

  it('takes the place back to the last session left, one delete at a time, and only for the last ones', async () => {
    const book = await seedBook();
    const readId = await seedRead(book.bookId, { startedOn: '2026-10-01', endedOn: null, outcome: null, origin: 'manual' });
    const [first, middle, last] = [
      await seedSession(book.bookId, readId, at('2026-10-05', '18:00'), 40),
      await seedSession(book.bookId, readId, at('2026-10-05', '20:00'), 60),
      await seedSession(book.bookId, readId, at('2026-10-05', '22:00'), 80),
    ];
    await seedStatus(book.bookId, 'reading');
    const end = at('2026-10-05', '23:00');
    await seedAudio(book.bookId, book.second, 80, end);
    await ctx.db
      .insert(schema.readingProgress)
      .values({ userId, bookFileId: book.epub, percentage: 80, cfi: 'epubcfi(/6/8)', updatedAt: end, lastReadAt: end, textUpdatedAt: end });

    await sessions.deleteSessions(book.bookId, [middle!], user);
    expect(await audio(book.bookId)).toMatchObject({ percentage: 80, revision: 5 });
    expect(await ebook(book.epub)).toMatchObject({ percentage: 80, cfi: 'epubcfi(/6/8)' });

    await sessions.deleteSessions(book.bookId, [last!], user);
    expect(await audio(book.bookId)).toMatchObject({ percentage: 40, currentFileId: book.first, positionSeconds: 400, revision: 6 });
    expect(await ebook(book.epub)).toMatchObject({ percentage: 40, cfi: null });
    expect((await status(book.bookId))!.status).toBe('reading');
    expect(pushRequests).toEqual([book.bookId]);

    // With no session left nothing says where the reader was.
    await sessions.deleteSessions(book.bookId, [first!], user);
    expect(await audio(book.bookId)).toMatchObject({ percentage: 40, revision: 6 });
  });

  it('leaves a place saved before the deleted sessions began, and one a session entered by hand would move', async () => {
    const book = await seedBook();
    const readId = await seedRead(book.bookId, { startedOn: '2026-10-01', endedOn: null, outcome: null });
    await seedSession(book.bookId, readId, at('2026-10-05', '18:00'), 40);
    const imported = await seedSession(book.bookId, readId, at('2026-10-05', '22:00'), 80);
    await seedStatus(book.bookId, 'reading');
    await seedAudio(book.bookId, book.second, 70, at('2026-10-05', '21:00'));

    await sessions.deleteSessions(book.bookId, [imported], user);
    expect(await audio(book.bookId)).toMatchObject({ percentage: 70, revision: 5 });

    const byHand = await seedSession(book.bookId, readId, at('2026-10-05', '20:30'), 90);
    await ctx.db
      .update(schema.readingSessions)
      .set({ source: 'manual', sessionId: `manual:${randomUUID()}` })
      .where(eq(schema.readingSessions.id, byHand));
    await sessions.deleteSessions(book.bookId, [byHand], user);
    expect(await audio(book.bookId)).toMatchObject({ percentage: 70, revision: 5 });
  });

  /** An open read with sessions that ended at these places, two hours apart from 18:00, and the audio left at the last known one. */
  async function seedEvening(...places: (number | null)[]) {
    const book = await seedBook();
    const readId = await seedRead(book.bookId, { startedOn: '2026-10-01', endedOn: null, outcome: null, origin: 'manual' });
    const ids: number[] = [];
    for (const [index, percentage] of places.entries()) {
      ids.push(await seedSession(book.bookId, readId, at('2026-10-05', `${18 + index * 2}:00`), percentage));
    }
    await seedStatus(book.bookId, 'reading');
    const last = places.findLastIndex((percentage) => percentage !== null);
    await seedAudio(book.bookId, book.second, places[last]!, at('2026-10-05', `${19 + last * 2}:00`));
    return { ...book, ids };
  }

  it('leaves an ebook place someone saved with no session after the deleted listening', async () => {
    const book = await seedEvening(40, 80);
    const read = at('2026-10-05', '23:00');
    await ctx.db
      .insert(schema.readingProgress)
      .values({ userId, bookFileId: book.epub, percentage: 55, cfi: 'epubcfi(/6/8)', updatedAt: read, lastReadAt: read, textUpdatedAt: read });

    await sessions.deleteSessions(book.bookId, [book.ids[1]!], user);

    expect(await audio(book.bookId)).toMatchObject({ percentage: 40, revision: 6 });
    expect(await ebook(book.epub)).toMatchObject({ percentage: 55, cfi: 'epubcfi(/6/8)', updatedAt: read, lastReadAt: read });
  });

  it('takes the place of an ebook with no audio back to the session before', async () => {
    const book = await seedEvening(40, 80);
    await ctx.db.delete(schema.audiobookProgress).where(eq(schema.audiobookProgress.bookId, book.bookId));
    await ctx.db.delete(schema.bookFiles).where(inArray(schema.bookFiles.id, [book.first, book.second]));
    await ctx.db.update(schema.readingSessions).set({ sessionType: 'read' }).where(eq(schema.readingSessions.bookId, book.bookId));
    const saved = at('2026-10-05', '20:50');
    await ctx.db
      .insert(schema.readingProgress)
      .values({ userId, bookFileId: book.epub, percentage: 80, cfi: 'epubcfi(/6/8)', updatedAt: saved, lastReadAt: saved, textUpdatedAt: saved });

    await sessions.deleteSessions(book.bookId, [book.ids[1]!], user);

    expect(await ebook(book.epub)).toMatchObject({ percentage: 40, cfi: null, lastReadAt: saved });
  });

  it.each([
    ['raised', 70],
    ['cleared', null],
  ])('leaves the place when the end of the last session is %s', async (_name, endProgress) => {
    const book = await seedEvening(40, 60);

    await sessions.updateSession(book.bookId, book.ids[1]!, { endProgress }, user);

    expect(await audio(book.bookId)).toMatchObject({ percentage: 60, revision: 5 });
  });

  it('takes the place to the lowered end of a last session made longer in the same change', async () => {
    const book = await seedEvening(40, 80);

    await sessions.updateSession(book.bookId, book.ids[1]!, { durationSeconds: 7200, endProgress: 50 }, user);

    expect(await audio(book.bookId)).toMatchObject({ percentage: 50, revision: 6 });
  });

  it('leaves the place when a later session is left that knows none', async () => {
    const book = await seedEvening(40, 80, null);

    await sessions.deleteSessions(book.bookId, [book.ids[1]!], user);

    expect(await audio(book.bookId)).toMatchObject({ percentage: 80, revision: 5 });
  });

  it('refuses a player that still holds the revision from before the place moved', async () => {
    const book = await seedEvening(40, 80);
    const player = ctx.app.get(AudiobookService, { strict: false });
    const { assets, revision: manifestRevision } = await player.getManifest(book.bookId, user);
    const { revision: baseRevision } = await audio(book.bookId);
    await sessions.deleteSessions(book.bookId, [book.ids[1]!], user);

    const save = { assetId: assets[1]!.assetId, positionMs: 210_000, capturedAt: new Date().toISOString(), operationId: randomUUID() };
    await expect(player.putPlaybackState(book.bookId, { ...save, baseRevision, manifestRevision }, user)).rejects.toMatchObject({ status: 409 });

    expect(await audio(book.bookId)).toMatchObject({ percentage: 40, revision: 6 });
  });

  it('takes no session entered by hand for the one that finished the read', async () => {
    const night = await seedNight();
    await sessions.deleteSessions(night.bookId, [night.asleep[0]!], user);
    await ctx.db
      .update(schema.readingSessions)
      .set({ source: 'manual', sessionId: `manual:${randomUUID()}` })
      .where(eq(schema.readingSessions.id, night.asleep[1]!));

    await sessions.deleteSessions(night.bookId, [night.asleep[1]!], user);

    expect((await status(night.bookId))!.status).toBe('read');
  });

  it('leaves two rated reads apart', async () => {
    const night = await seedNight({ rating: 4 });
    const open = await seedRead(night.bookId, { startedOn: '2026-10-07', outcome: null, rating: 2 });
    await ctx.db.update(schema.userBookStatus).set({ status: 'rereading' }).where(eq(schema.userBookStatus.bookId, night.bookId));

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    expect((await liveReads(night.bookId)).map(({ id, rating, outcome }) => [id, rating, outcome])).toEqual([
      [night.readId, 4, 'completed'],
      [open, 2, null],
    ]);
  });

  it('locks reads before status, as a status rebuild does', async () => {
    const night = await seedNight();
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const rebuild = ctx.db.transaction(async (tx) => {
      await tx.select().from(schema.readingAttempts).where(eq(schema.readingAttempts.id, night.readId)).for('no key update');
      locked();
      for (let waiting = 0, tries = 0; waiting === 0; tries += 1) {
        if (tries > 200) throw new Error('The undo never waited');
        await new Promise((resolve) => setTimeout(resolve, 25));
        const result = await ctx.db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        waiting = result.rows[0]!.waiting;
      }
      await tx
        .select()
        .from(schema.userBookStatus)
        .where(and(eq(schema.userBookStatus.userId, userId), eq(schema.userBookStatus.bookId, night.bookId)))
        .for('update');
    });
    await holding;
    const undo = sessions.deleteSessions(night.bookId, night.asleep, user);

    await expect(Promise.all([rebuild, undo])).resolves.toBeDefined();
    expect((await status(night.bookId))!.status).toBe('reading');
  });

  it('is Read again after an earlier finish, even with an abandoned read since', async () => {
    const night = await seedNight({}, false);
    await seedRead(night.bookId, { startedOn: '2025-01-01', endedOn: '2025-02-01' });
    await seedRead(night.bookId, { startedOn: '2026-03-01', endedOn: '2026-04-01', outcome: 'abandoned' });
    await sessions.deleteSessions(night.bookId, night.asleep, user);
    expect(await status(night.bookId)).toMatchObject({ status: 'read', finishedAt: new Date('2025-02-01T00:00:00.000Z') });

    const never = await seedNight({}, false);
    await seedRead(never.bookId, { startedOn: '2026-03-01', endedOn: '2026-04-01', outcome: 'skimmed' });
    await sessions.deleteSessions(never.bookId, never.asleep, user);
    expect(await status(never.bookId)).toMatchObject({ status: 'unread', startedAt: null, finishedAt: null });
  });

  it('records a finish made again on the day of the one taken back, once', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const night = await seedNight({ endedOn: today }, false);
    // The finishing session has to cover the day the read ended.
    const midnight = new Date(`${today}T00:00:00.000Z`);
    await ctx.db
      .update(schema.readingSessions)
      .set({ startedAt: midnight, endedAt: midnight })
      .where(eq(schema.readingSessions.bookId, night.bookId));
    const itemId = await linkAbs(night.bookId);
    await sessions.deleteSessions(night.bookId, night.asleep, user);
    expect(await liveReads(night.bookId)).toEqual([]);

    const finishedAt = Date.now() + 1000;
    for (let run = 0; run < 2; run += 1) {
      await forceSync(absItem(itemId, { lastUpdate: finishedAt, finishedAt }));
      expect(await liveReads(night.bookId)).toEqual([expect.objectContaining({ origin: 'audiobookshelf', outcome: 'completed' })]);
      expect((await status(night.bookId))!.status).toBe('read');
    }

    // The finish that stands answers for the day, not the one taken back, so a restart that day stays open.
    const restart = await seedRead(night.bookId, { startedOn: today, outcome: null });
    await forceSync(absItem(itemId, { lastUpdate: finishedAt + 1, finishedAt }));
    expect((await liveReads(night.bookId)).find(({ id }) => id === restart)).toMatchObject({ outcome: null });
  });

  it('touches only the reader who made the change', async () => {
    const night = await seedNight();
    const [other] = await ctx.db
      .insert(schema.users)
      .values({ username: `awake-${randomUUID().slice(0, 8)}`, name: 'Awake', passwordHash: 'unused' })
      .returning({ id: schema.users.id });
    const theirs = await seedRead(night.bookId, { userId: other!.id, startedOn: '2026-10-01', endedOn: '2026-10-06' });
    await ctx.db.insert(schema.userBookStatus).values({ userId: other!.id, bookId: night.bookId, status: 'read', source: 'auto' });

    await sessions.deleteSessions(night.bookId, night.asleep, user);

    const [read] = await ctx.db.select().from(schema.readingAttempts).where(eq(schema.readingAttempts.id, theirs));
    const [shown] = await ctx.db.select().from(schema.userBookStatus).where(eq(schema.userBookStatus.userId, other!.id));
    await ctx.db.delete(schema.users).where(eq(schema.users.id, other!.id));
    expect(read).toMatchObject({ outcome: 'completed', deletedAt: null });
    expect(shown!.status).toBe('read');
  });
});
