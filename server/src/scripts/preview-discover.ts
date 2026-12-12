import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { normalizeAudibleDomain } from '../common/utils/metadata-provider-hosts.utils';
import { createPostgresClientConfig } from '../db/postgres-connection-config';
import * as schema from '../db/schema';
import { DiscoverBuilderService, type BuildResult, type SuggestionDropReason } from '../modules/discover/discover-builder.service';
import { MemoryDiscoverCache } from '../modules/discover/discover-cache';
import { DiscoverReadingRepository } from '../modules/discover/discover-reading.repository';
import { DiscoverTitlesService } from '../modules/discover/discover-titles.service';
import type { Vote } from '../modules/discover/pipeline/pick-scoring';
import { AudibleSimilarClient, DiscoverSourceError } from '../modules/discover/providers/audible-similar.client';
import { ProviderConfigService } from '../modules/metadata-preferences/provider-config.service';

const USAGE = 'Usage: preview-discover.ts [userId] [--audible-domain=com]';
const MAX_USER_ID = 2_147_483_647;
const DROP_REASONS: SuggestionDropReason[] = ['known', 'started series', 'language', 'adult or edition', 'no first book'];

class PreviewInputError extends Error {}

function previewOptions(): { userId?: number; domain?: string } {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs({ allowPositionals: true, options: { 'audible-domain': { type: 'string' } } });
  } catch {
    throw new PreviewInputError(USAGE);
  }

  const [id, extra] = args.positionals;
  const userId = id === undefined ? undefined : Number(id);
  if (extra !== undefined || (userId !== undefined && (!/^\d+$/.test(id) || userId < 1 || userId > MAX_USER_ID))) {
    throw new PreviewInputError(USAGE);
  }

  const domain = args.values['audible-domain'];
  if (domain !== undefined && (typeof domain !== 'string' || normalizeAudibleDomain(domain) !== domain)) {
    throw new PreviewInputError('Use an Audible domain suffix such as com or co.uk.');
  }
  return { userId, domain };
}

async function listReaders(db: NodePgDatabase<typeof schema>): Promise<void> {
  const { books, userBookStatus, userBookRatings } = schema;
  const { rows } = await db.execute<{ userId: number; finished: number; rated: number }>(sql`
    with activity as (
      select ${userBookStatus.userId}, ${userBookStatus.bookId}, ${userBookStatus.status} = ${'read'} as finished, false as rated
      from ${userBookStatus}
      union all
      select ${userBookRatings.userId}, ${userBookRatings.bookId}, false, ${userBookRatings.rating} is not null
      from ${userBookRatings}
    )
    select activity.user_id as "userId", count(*) filter (where finished)::int as finished, count(*) filter (where rated)::int as rated
    from activity
    inner join ${books} on ${books.id} = activity.book_id
    group by activity.user_id
    order by finished desc, activity.user_id
  `);
  for (const { userId, finished, rated } of rows) console.log(`User ${userId}  finished=${finished}  rated=${rated}`);
  if (!rows.length) console.log('No users with reading activity.');
}

function formatVotingVoices(votes: Vote[]): string {
  const voices = new Map<number, { title: string; voters: Map<string, number[]> }>();
  for (const { seed, position, voice = seed } of votes) {
    const entry = voices.get(voice.rank) ?? { title: voice.title, voters: new Map<string, number[]>() };
    const positions = entry.voters.get(seed.title) ?? [];
    positions.push(position + 1);
    entry.voters.set(seed.title, positions);
    voices.set(voice.rank, entry);
  }
  return [...voices.values()]
    .map(({ title, voters }) => {
      const sources = [...voters].map(([seed, positions]) => `${seed} #${positions.sort((a, b) => a - b).join(', ')}`);
      return `${title} [${sources.join('; ')}]`;
    })
    .join(' / ');
}

function printPreview(result: BuildResult, rowsRead: number, suggestions: ReadonlyMap<string, SuggestionDropReason | null>): void {
  const seeds = result.state === 'ready' ? result.seeds : [];
  const picks = result.state === 'ready' ? result.picks : [];
  let retained = 0;
  const dropped = new Map(DROP_REASONS.map((reason) => [reason, 0]));
  for (const reason of suggestions.values()) {
    if (reason === null) retained++;
    else dropped.set(reason, (dropped.get(reason) ?? 0) + 1);
  }

  console.log(`State: ${result.state}`);
  for (const { seed, matched } of seeds) {
    const label = matched ? `Seed ${seed.rank + 1}` : 'Unmatched seed';
    console.log(`${label}. ${seed.title} by ${seed.authors.join(', ')}`);
  }
  if (result.state === 'ready') {
    const byAsin = new Map(picks.map((pick) => [pick.title.asin, pick]));
    for (const section of result.sections) {
      console.log(`\n${section.title}`);
      for (const [index, item] of section.items.entries()) {
        const pick = byAsin.get(item.audibleId ?? '')!;
        const { seedTitle, otherSeedCount } = item.reason;
        const reason = otherSeedCount ? `${seedTitle} (+${otherSeedCount} other ${otherSeedCount === 1 ? 'voice' : 'voices'})` : seedTitle;
        console.log(
          `  ${index + 1}. ${item.title} by ${item.authors.join(', ')} | score ${pick.score.toFixed(3)} | because you read ${reason} | Audible voices ${formatVotingVoices(pick.votes)}`,
        );
      }
    }
  }

  console.log(`\nRows read: ${rowsRead} | Reported seeds: ${seeds.length} | Seeds matched: ${seeds.filter(({ matched }) => matched).length}`);
  console.log(`Distinct suggestions before filtering (Audible IDs): ${suggestions.size}`);
  console.log(`Distinct suggestions after filtering (Audible IDs): ${retained} | Distinct picks (works): ${picks.length}`);
  console.log(`Dropped by reason (Audible IDs): ${[...dropped].map(([reason, count]) => `${reason}=${count}`).join(', ')}`);
}

async function main(): Promise<void> {
  const { userId, domain } = previewOptions();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new PreviewInputError('Set DATABASE_URL to the preview database.');
  const pgConfig = createPostgresClientConfig(databaseUrl);
  if (!pgConfig.database) throw new PreviewInputError('DATABASE_URL must name the preview database.');
  console.log(`Database: ${JSON.stringify(pgConfig.database)}`);

  Logger.overrideLogger(false);
  const pool = new Pool({ ...pgConfig, max: 1, options: '-c default_transaction_read_only=on' });
  try {
    const db = drizzle(pool, { schema });
    if (userId === undefined) {
      await listReaders(db);
      return;
    }

    const providerConfig =
      domain === undefined ? new ProviderConfigService(db) : { getConfig: () => Promise.resolve({ audible: { enabled: true, domain } }) };
    const titles = new DiscoverTitlesService(new AudibleSimilarClient(), new MemoryDiscoverCache());
    const builder = new DiscoverBuilderService(new DiscoverReadingRepository(db), titles, providerConfig);
    const suggestions = new Map<string, SuggestionDropReason | null>();
    let rowsRead = 0;
    const result = await builder.build(userId, [], {
      onRowsRead: (count) => (rowsRead = count),
      onSuggestion: ({ asin }, reason) => {
        if (reason === null || !suggestions.has(asin)) suggestions.set(asin, reason);
      },
    });

    printPreview(result, rowsRead, suggestions);
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  if (error instanceof PreviewInputError || error instanceof DiscoverSourceError) console.error(error.message);
  else console.error('Discover preview failed. On a database copy without app_settings, pass --audible-domain=com.');
  process.exitCode = 1;
});
