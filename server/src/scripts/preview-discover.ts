import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { normalizeAudibleDomain } from '../common/utils/metadata-provider-hosts.utils';
import { appConfig } from '../config/config';
import { createPostgresClientConfig } from '../db/postgres-connection-config';
import * as schema from '../db/schema';
import { AwardMatcherService } from '../modules/discover/awards/award-matcher.service';
import { parseAward } from '../modules/discover/awards/award-parser';
import { AWARDS } from '../modules/discover/awards/award.config';
import { WikipediaClient } from '../modules/discover/awards/wikipedia.client';
import { DiscoverBuilderService, type BuildResult, type SuggestionDropReason } from '../modules/discover/discover-builder.service';
import { MemoryDiscoverCache } from '../modules/discover/discover-cache';
import { DiscoverReadingRepository } from '../modules/discover/discover-reading.repository';
import { DiscoverTitlesService } from '../modules/discover/discover-titles.service';
import type { Vote } from '../modules/discover/pipeline/pick-scoring';
import { AudibleSimilarClient } from '../modules/discover/providers/audible-similar.client';
import { DiscoverSourceError } from '../modules/discover/providers/discover-source';
import { ProviderOperationExecutor } from '../modules/metadata-cache/provider-operation-executor.service';
import { MetadataFetchService } from '../modules/metadata-fetch/metadata-fetch.service';
import { ProviderRegistry } from '../modules/metadata-fetch/provider-registry';
import { ProviderThrottleTracker } from '../modules/metadata-fetch/provider-throttle.tracker';
import { AmazonProvider } from '../modules/metadata-fetch/providers/amazon/amazon.provider';
import { AudibleProvider } from '../modules/metadata-fetch/providers/audible/audible.provider';
import { AudnexusProvider } from '../modules/metadata-fetch/providers/audnexus/audnexus.provider';
import { GoodreadsProvider } from '../modules/metadata-fetch/providers/goodreads/goodreads.provider';
import { GoogleProvider } from '../modules/metadata-fetch/providers/google/google.provider';
import { HardcoverClient } from '../modules/metadata-fetch/providers/hardcover/hardcover.client';
import { HardcoverProvider } from '../modules/metadata-fetch/providers/hardcover/hardcover.provider';
import { ITunesProvider } from '../modules/metadata-fetch/providers/itunes/itunes.provider';
import { KoboProvider } from '../modules/metadata-fetch/providers/kobo/kobo.provider';
import { LibroFmProvider } from '../modules/metadata-fetch/providers/librofm/librofm.provider';
import { OpenLibraryProvider } from '../modules/metadata-fetch/providers/open-library/open-library.provider';
import { RanobeDbClient } from '../modules/metadata-fetch/providers/ranobedb/ranobedb.client';
import { RanobeDbProvider } from '../modules/metadata-fetch/providers/ranobedb/ranobedb.provider';
import { MetadataPreferenceResolver } from '../modules/metadata-preferences/metadata-preference-resolver';
import { MetadataPreferencesService } from '../modules/metadata-preferences/metadata-preferences.service';
import { ProviderConfigService } from '../modules/metadata-preferences/provider-config.service';

const USAGE = 'Usage: preview-discover.ts [userId] [--audible-domain=com] | --awards';
const MAX_USER_ID = 2_147_483_647;
const DROP_REASONS: SuggestionDropReason[] = ['known', 'started series', 'language', 'adult or edition', 'no first book'];

class PreviewInputError extends Error {}

function previewOptions(): { userId?: number; domain?: string; awards: boolean } {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs({ allowPositionals: true, options: { 'audible-domain': { type: 'string' }, awards: { type: 'boolean' } } });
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
  const awards = args.values.awards === true;
  if (awards && (id !== undefined || domain !== undefined)) throw new PreviewInputError(USAGE);
  return { userId, domain, awards };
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
        if (item.reason.kind !== 'seeds') continue;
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

function createAwardMatcher(db: NodePgDatabase<typeof schema>): AwardMatcherService {
  const config = new ProviderConfigService(db);
  // ComicVine is left out, since the matcher rejects comics. Providers added over HTTP load only in the running server.
  const registry = new ProviderRegistry([
    new GoogleProvider(config),
    new GoodreadsProvider(config),
    new AmazonProvider(config),
    new OpenLibraryProvider(config),
    new ITunesProvider(config),
    new AudibleProvider(config),
    new AudnexusProvider(config),
    new LibroFmProvider(config),
    new HardcoverProvider(new HardcoverClient(), config),
    new RanobeDbProvider(new RanobeDbClient(), config),
    new KoboProvider(config, appConfig()),
  ]);
  // The preview writes nothing, so it bypasses the metadata cache and never reaches what the cache needs.
  const unused = null as never;
  const executor = new ProviderOperationExecutor(unused, unused, unused, unused, unused, unused);
  const metadata = new MetadataFetchService(registry, new ProviderThrottleTracker(), unused, executor, unused);
  return new AwardMatcherService(
    { search: (params) => metadata.search(params, undefined, { directive: { policy: 'bypass', allowFallback: false } }) },
    new MetadataPreferencesService(db, new MetadataPreferenceResolver()),
  );
}

async function previewAwards(db: NodePgDatabase<typeof schema>): Promise<void> {
  const wikipedia = new WikipediaClient();
  const matcher = createAwardMatcher(db);
  for (const award of AWARDS) {
    console.log(`\n${award.title}${award.category ? `, ${award.category}` : ''}`);
    let wikitext: string;
    try {
      wikitext = await wikipedia.wikitext(award.page);
    } catch (error) {
      if (!(error instanceof DiscoverSourceError)) throw error;
      console.log(`  ${error.message}`);
      continue;
    }
    const result = parseAward(wikitext, award);
    if (!result) {
      console.log('  No complete result on the page.');
      continue;
    }

    console.log(`  ${result.year}, ${result.books.length} books`);
    for (const book of result.books) {
      const { item, matched, failed } = await matcher.match(book);
      const series = item.seriesName ? `${item.seriesName} #${item.seriesIndex ?? '?'}` : 'none';
      console.log(`  ${book.result === 'winner' ? '*' : '-'} ${item.title} by ${item.authors.join(', ')}`);
      console.log(
        `      ${matched ? 'matched' : 'NOT MATCHED'}${failed ? ', a provider failed' : ''} | year ${item.year ?? 'none'} | series ${series} | ISBN ${item.isbn13 ?? 'none'} | Audible ${item.audibleId ?? 'none'}`,
      );
      console.log(`      cover ${item.coverUrl ?? 'none'}`);
      console.log(`      ${item.description?.slice(0, 120) ?? 'no description'}`);
    }
  }
}

async function main(): Promise<void> {
  const { userId, domain, awards } = previewOptions();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new PreviewInputError('Set DATABASE_URL to the preview database.');
  const pgConfig = createPostgresClientConfig(databaseUrl);
  if (!pgConfig.database) throw new PreviewInputError('DATABASE_URL must name the preview database.');
  console.log(`Database: ${JSON.stringify(pgConfig.database)}`);

  Logger.overrideLogger(false);
  const pool = new Pool({ ...pgConfig, max: 1, options: '-c default_transaction_read_only=on' });
  try {
    const db = drizzle(pool, { schema });
    if (awards) {
      await previewAwards(db);
      return;
    }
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
