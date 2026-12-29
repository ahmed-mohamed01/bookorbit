import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../../db';
import { authors, bookAuthors, bookMetadata, userBookNotes, users } from '../../../db/schema';
import { REVIEW_NOTICE_WAIT_MS, REVIEWS_WAITING_BUILD_DELAY_MS } from '../discover.constants';
import { discoverMyReviews as reviews, discoverMyReviewSettings as settings, discoverUserState as state } from '../schema/discover.schema';

export type ReviewPosition = Pick<typeof userBookNotes.$inferSelect, 'userId' | 'bookId'>;
type SaveReview = typeof reviews.$inferInsert;
type ReviewInput = Pick<SaveReview, 'userId' | 'bookId' | 'reviewHash'> & { generation: number };

const notes = userBookNotes;
const matchingReview = and(eq(notes.userId, reviews.userId), eq(notes.bookId, reviews.bookId));
const activeReader = and(eq(users.id, notes.userId), eq(users.active, true));
/** Notes are only taken of a reader who has been shown for a while that they are sent: no row means not shown. */
const mayBeSent = and(eq(settings.enabled, true), sql`${settings.shownAt} <= now() - ${REVIEW_NOTICE_WAIT_MS} * interval '1 millisecond'`);
const shownFirst = sql`coalesce(${settings.shownAt}, excluded.shown_at)`;

@Injectable()
export class MyReviewsRepository {
  constructor(@Inject(DB) private readonly db: NodePgDatabase) {}

  async preference(userId: number): Promise<{ enabled: boolean; shown: boolean }> {
    const [row] = await this.db.select({ enabled: settings.enabled, shownAt: settings.shownAt }).from(settings).where(eq(settings.userId, userId));
    return { enabled: row?.enabled ?? true, shown: !!row?.shownAt };
  }

  async markShown(userId: number): Promise<void> {
    await this.db
      .insert(settings)
      .values({ userId, shownAt: new Date() })
      .onConflictDoUpdate({ target: settings.userId, set: { shownAt: shownFirst } });
  }

  async setEnabled(userId: number, enabled: boolean): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .insert(settings)
        .values({ userId, enabled, generation: enabled ? 0 : 1, shownAt: new Date() })
        .onConflictDoUpdate({
          target: settings.userId,
          set: {
            enabled,
            generation: sql`case when ${settings.enabled} is distinct from excluded.enabled then ${settings.generation} + 1 else ${settings.generation} end`,
            shownAt: shownFirst,
          },
        });
      if (!enabled) await tx.delete(reviews).where(eq(reviews.userId, userId));
    });
  }

  scan(after: ReviewPosition, limit: number, userId?: number) {
    return this.noteRows(
      and(sql`(${notes.userId}, ${notes.bookId}) > (${after.userId}, ${after.bookId})`, userId === undefined ? undefined : eq(notes.userId, userId)),
    )
      .orderBy(notes.userId, notes.bookId)
      .limit(limit);
  }

  scanUnread(limit: number) {
    return this.noteRows(isNull(reviews.userId)).orderBy(desc(notes.updatedAt), notes.userId, notes.bookId).limit(limit);
  }

  private noteRows(condition: SQL | undefined) {
    return this.db
      .select({
        userId: notes.userId,
        bookId: notes.bookId,
        note: notes.note,
        generation: settings.generation,
        title: sql<string>`${bookMetadata.title}`,
        authors: sql<string[]>`array(
          select ${authors.name} from ${bookAuthors} inner join ${authors} on ${authors.id} = ${bookAuthors.authorId}
          where ${bookAuthors.bookId} = ${notes.bookId} order by ${bookAuthors.displayOrder}, ${bookAuthors.authorId} limit 1
        )`,
        seriesName: bookMetadata.seriesName,
        description: bookMetadata.description,
        audibleId: bookMetadata.audibleId,
        goodreadsId: bookMetadata.goodreadsId,
        savedKey: reviews.workKey,
        reviewHash: reviews.reviewHash,
        recordHash: reviews.recordHash,
        extraction: reviews.extraction,
        vectorModel: reviews.vectorModel,
      })
      .from(notes)
      .innerJoin(bookMetadata, eq(bookMetadata.bookId, notes.bookId))
      .innerJoin(users, activeReader)
      .innerJoin(settings, eq(settings.userId, notes.userId))
      .leftJoin(reviews, matchingReview)
      .where(and(condition, isNotNull(notes.note), isNotNull(bookMetadata.title), mayBeSent));
  }

  async current(input: ReviewInput): Promise<boolean> {
    const [row] = await this.db
      .select({ bookId: notes.bookId })
      .from(notes)
      .innerJoin(users, activeReader)
      .innerJoin(settings, eq(settings.userId, notes.userId))
      .where(and(noteMatches(input), mayBeSent, eq(settings.generation, input.generation)));
    return !!row;
  }

  async save(generation: number, row: SaveReview): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.insert(settings).values({ userId: row.userId }).onConflictDoNothing();
      const [preference] = await tx.select().from(settings).where(eq(settings.userId, row.userId)).for('update');
      if (!preference?.enabled || !preference.shownAt || preference.generation !== generation) return false;
      const [note] = await tx.select({ bookId: notes.bookId }).from(notes).where(noteMatches(row)).for('update');
      if (!note) return false;
      await tx
        .insert(reviews)
        .values(row)
        .onConflictDoUpdate({ target: [reviews.userId, reviews.bookId], set: row });
      const dueAt = new Date(Date.now() + REVIEWS_WAITING_BUILD_DELAY_MS);
      await tx
        .update(state)
        .set({ dueAt })
        .where(and(eq(state.userId, row.userId), or(isNull(state.dueAt), gt(state.dueAt, dueAt))));
      return true;
    });
  }

  readPage(userId: number, after: number, limit: number) {
    return this.db
      .select({
        bookId: reviews.bookId,
        workKey: reviews.workKey,
        extraction: reviews.extraction,
        vectorModel: reviews.vectorModel,
        vectors: reviews.vectors,
      })
      .from(reviews)
      .innerJoin(settings, eq(settings.userId, reviews.userId))
      .where(and(eq(reviews.userId, userId), eq(settings.enabled, true), gt(reviews.bookId, after), isNotNull(reviews.extraction)))
      .orderBy(reviews.bookId)
      .limit(limit);
  }
}

function noteMatches({ userId, bookId, reviewHash }: Omit<ReviewInput, 'generation'>) {
  return and(eq(notes.userId, userId), eq(notes.bookId, bookId), sql`encode(sha256(convert_to(${notes.note}, 'UTF8')), 'hex') = ${reviewHash}`);
}
