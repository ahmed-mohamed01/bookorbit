import { readFileSync } from 'node:fs';

import { and, count, eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { chunk } from '../common/utils/batch.utils';
import { userBookNotes } from '../db/schema/reader';
import { assertReplayDatabase, replayPoolConfig } from './replay-database';

const MARKER = '[TEST] ';
const USAGE = 'Usage: test-reviews.ts add <userId> <file> | remove <userId>. Add takes a JSON array of {bookId, text}.';
// The upstream note length constraint includes the marker.
const MAX_NOTE_LENGTH = 10_000;
// Keep each insert well below the PostgreSQL parameter limit.
const INSERT_PAGE = 500;

function readNotes(path: string, userId: number): (typeof userBookNotes.$inferInsert)[] {
  try {
    const entries: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(entries)) throw new Error();
    return entries.map((entry: unknown) => {
      const { bookId, text } = entry as { bookId?: unknown; text?: unknown };
      if (typeof bookId !== 'number' || !Number.isSafeInteger(bookId) || bookId < 1 || typeof text !== 'string' || !text.trim()) throw new Error();
      const note = text.startsWith(MARKER) ? text : MARKER + text;
      if (note.length > MAX_NOTE_LENGTH) throw new Error();
      return { userId, bookId, note };
    });
  } catch {
    throw new Error('Could not read the invented notes file.');
  }
}

export async function changeTestReviews(args: string[], databaseUrl: string | undefined): Promise<{ before: number; after: number }> {
  const [action, id, path, ...extra] = args;
  const userId = Number(id);
  if (!Number.isSafeInteger(userId) || userId < 1 || extra.length || !(action === 'add' ? path : action === 'remove' && path === undefined)) {
    throw new Error(USAGE);
  }
  const config = replayPoolConfig(databaseUrl);
  const notes = action === 'add' ? readNotes(path, userId) : [];
  const pool = new Pool(config);
  try {
    const client = await pool.connect();
    try {
      await assertReplayDatabase(client);
      const db = drizzle(client);
      const tagged = and(eq(userBookNotes.userId, userId), like(userBookNotes.note, MARKER + '%'));
      return await db.transaction(
        async (tx) => {
          const total = async () => (await tx.select({ notes: count() }).from(userBookNotes).where(tagged))[0].notes;
          const before = await total();
          if (action === 'remove') await tx.delete(userBookNotes).where(tagged);
          else for (const page of chunk(notes, INSERT_PAGE)) await tx.insert(userBookNotes).values(page).onConflictDoNothing();
          return { before, after: await total() };
        },
        { accessMode: 'read write' },
      );
    } finally {
      client.release();
    }
  } catch {
    throw new Error('Could not update invented notes on the replay database.');
  } finally {
    await pool.end();
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  void changeTestReviews(process.argv.slice(2), process.env.DATABASE_URL)
    .then(({ before, after }) => console.log(`Test notes before: ${before}. After: ${after}.`))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : 'Invented notes operation failed.');
      process.exitCode = 1;
    });
}
