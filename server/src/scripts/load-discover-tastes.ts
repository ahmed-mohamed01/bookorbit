import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { createPostgresClientConfig } from '../db/postgres-connection-config';
import * as schema from '../db/schema';
import { DiscoverReadingRepository } from '../modules/recommendations/discover-reading.repository';
import { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { selectPool } from '../modules/recommendations/pipeline/taste-pool';
import { tasteBooks, tasteLikes } from '../modules/recommendations/tastes/taste-books';
import { importTastes, readTasteFile, type TasteFile } from '../modules/recommendations/tastes/taste-import';
import { TasteStoreRepository } from '../modules/recommendations/tastes/taste-store.repository';

const USAGE = 'Usage: load-discover-tastes <file.json> <userId> [--replace]';
const MAX_USER_ID = 2_147_483_647;

class LoadInputError extends Error {}

function loadOptions(): { path: string; userId: number; replace: boolean } {
  let parsed;
  try {
    parsed = parseArgs({ allowPositionals: true, options: { replace: { type: 'boolean', default: false } } });
  } catch {
    throw new LoadInputError(USAGE);
  }
  const [path, id] = parsed.positionals;
  const userId = Number(id);
  if (parsed.positionals.length !== 2 || !/^\d+$/.test(id) || userId < 1 || userId > MAX_USER_ID) throw new LoadInputError(USAGE);
  return { path, userId, replace: parsed.values.replace };
}

async function readFileOf(path: string): Promise<TasteFile> {
  try {
    return readTasteFile(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    throw new LoadInputError(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main(): Promise<void> {
  const { path, userId, replace } = loadOptions();
  const file = await readFileOf(path);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new LoadInputError('Set DATABASE_URL to the database to load into.');
  const pgConfig = createPostgresClientConfig(databaseUrl);
  console.log(`Database: ${JSON.stringify(pgConfig.database)}`);

  const pool = new Pool({ ...pgConfig, max: 1 });
  try {
    const db = drizzle(pool, { schema });
    const [user] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.id, userId));
    if (!user) throw new LoadInputError(`There is no user ${userId}.`);
    const store = new TasteStoreRepository(drizzle(pool));
    const before = await store.find(userId);
    if (before?.tastes.length && !replace) {
      throw new LoadInputError(
        `User ${userId} already has ${before.tastes.length} groups, saved ${before.builtAt.toISOString()}. Pass --replace to put these in their place.`,
      );
    }

    const discover = new DiscoverStoreRepository(drizzle(pool));
    const rows = await new DiscoverReadingRepository(db).readingRows(userId);
    const likes = tasteLikes(await discover.likes(userId), rows);
    const now = new Date();
    const books = tasteBooks(selectPool(rows, likes, now, await discover.dismissals(userId), { includeReading: true, readerSignals: true }), rows);
    const { stored, notFound, ambiguous, empty } = importTastes(file, books, rows);
    for (const title of notFound) console.log(`Not among the liked books: ${title}`);
    for (const title of ambiguous) console.log(`More than one liked book fits, so name its author: ${title}`);
    for (const name of empty) console.log(`Left out, as none of its books was found: ${name}`);
    if (!stored.tastes.length) throw new LoadInputError('No group has a book this reader likes, so nothing was saved.');
    await store.save(userId, stored, now);
    for (const { name, core, also } of stored.tastes) console.log(`${name}: ${core.length} books, ${also.length} beside them`);
    console.log(`Saved ${stored.tastes.length} groups for user ${userId}.`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof LoadInputError ? error.message : error);
  process.exitCode = 1;
});
