import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { createPostgresClientConfig } from '../db/postgres-connection-config';
import * as schema from '../db/schema';
import { DiscoverReadingRepository } from '../modules/recommendations/discover-reading.repository';
import { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import type { SavedFeel } from '../modules/recommendations/feel/feel.service';
import { appealWeights } from '../modules/recommendations/pipeline/appeal-weights';
import { RECORD_VERSION, type BookRecord } from '../modules/recommendations/pipeline/book-record';
import { isFastRead, signalVerdict, usualIntensity } from '../modules/recommendations/pipeline/reader-signals';
import { formatRecordReport, summarizeRecords } from '../modules/recommendations/pipeline/record-report';
import { verdictOf } from '../modules/recommendations/pipeline/taste-pool';
import { workKey } from '../modules/recommendations/pipeline/work-identity';

const USAGE = 'Usage: preview-discover-records.ts <userId> [--limit=50]';
const MAX_USER_ID = 2_147_483_647;
const KEYS_PER_READ = 1000;

class PreviewInputError extends Error {}

function previewArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { limit: { type: 'string', default: '50' } },
    });
  } catch {
    throw new PreviewInputError(USAGE);
  }
}

function previewOptions(): { userId: number; limit: number } {
  const { positionals, values } = previewArgs();
  const [id] = positionals;
  const userId = Number(id);
  const limit = Number(values.limit);
  if (positionals.length !== 1 || !/^\d+$/.test(id) || userId < 1 || userId > MAX_USER_ID) {
    throw new PreviewInputError(USAGE);
  }
  if (!/^\d+$/.test(values.limit) || limit < 1 || limit > 1000) throw new PreviewInputError(USAGE);
  return { userId, limit };
}

async function savedRecords(store: DiscoverStoreRepository, keys: string[]): Promise<Map<string, BookRecord>> {
  const records = new Map<string, BookRecord>();
  for (let start = 0; start < keys.length; start += KEYS_PER_READ) {
    const saved = await store.getMany<SavedFeel>('feel', 'v1', keys.slice(start, start + KEYS_PER_READ));
    for (const [key, { record }] of saved) {
      if (record?.version === RECORD_VERSION) records.set(key, record);
    }
  }
  return records;
}

async function main(): Promise<void> {
  const { userId, limit } = previewOptions();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new PreviewInputError('Set DATABASE_URL to the preview database.');
  const pgConfig = createPostgresClientConfig(databaseUrl);
  if (!pgConfig.database) throw new PreviewInputError('DATABASE_URL must name the preview database.');
  console.log(`Database: ${JSON.stringify(pgConfig.database)}`);

  Logger.overrideLogger(false);
  const pool = new Pool({ ...pgConfig, max: 1, options: '-c default_transaction_read_only=on' });
  try {
    const db = drizzle(pool, { schema });
    const rows = await new DiscoverReadingRepository(db).readingRows(userId);
    const usual = usualIntensity(rows);
    const judged = rows
      .flatMap((row) => {
        const verdict = verdictOf(row);
        return verdict === null ? [] : [{ row, verdict }];
      })
      .sort((a, b) => b.verdict - a.verdict || a.row.title.localeCompare(b.row.title))
      .map(({ row, verdict }) => ({ row, verdict, key: workKey(row) }));
    const keys = [...new Set(judged.map(({ key }) => key))];
    const records = await savedRecords(new DiscoverStoreRepository(drizzle(pool)), keys);
    const entries = judged.map(({ row, verdict, key }) => {
      const record = records.get(key) ?? null;
      return {
        title: row.title,
        verdict,
        withSignals: signalVerdict(verdict, row, usual),
        completedReads: row.completedReads ?? 0,
        fast: isFastRead(row, usual),
        record,
        weights: record ? appealWeights(record, row) : [],
        audibleId: row.audibleId,
      };
    });
    if (entries.length) console.log(formatRecordReport(entries.slice(0, limit)));
    console.log(summarizeRecords(entries));
  } finally {
    await pool.end();
  }
}

function failureCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code;
  return undefined;
}

void main().catch((error: unknown) => {
  if (error instanceof PreviewInputError) {
    console.error(error.message);
  } else {
    const errorClass = error instanceof Error ? error.constructor.name : 'UnknownError';
    const cause = typeof error === 'object' && error !== null && 'cause' in error ? error.cause : undefined;
    const code = failureCode(error) ?? failureCode(cause);
    console.error(`Discover record preview failed: ${errorClass}${code === undefined ? '' : ` (${code})`}`);
  }
  process.exitCode = 1;
});
