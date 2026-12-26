import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { normalizeAudibleDomain } from '../common/utils/metadata-provider-hosts.utils';
import { appConfig } from '../config/config';
import { createPostgresClientConfig } from '../db/postgres-connection-config';
import * as schema from '../db/schema';
import { AwardMatcherService } from '../modules/recommendations/awards/award-matcher.service';
import { parseAward } from '../modules/recommendations/awards/award-parser';
import { indexAwardMentions } from '../modules/recommendations/awards/award-mentions.service';
import { AwardStoreRepository } from '../modules/recommendations/awards/award-store.repository';
import type { AwardCatalogYear } from '../modules/recommendations/awards/award-year';
import { AWARDS } from '../modules/recommendations/awards/award.config';
import { WikipediaClient } from '../modules/recommendations/awards/wikipedia.client';
import { DiscoverBuilderService, type BuildResult, type SuggestionDropReason } from '../modules/recommendations/discover-builder.service';
import { MemoryDiscoverCache } from '../modules/recommendations/discover-cache';
import { DiscoverReadingRepository } from '../modules/recommendations/discover-reading.repository';
import { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import { GuardianClient } from '../modules/recommendations/lists/guardian.client';
import { ListStoreRepository, type StoredList } from '../modules/recommendations/lists/list-store.repository';
import { GoodreadsBudget } from '../modules/recommendations/lists/goodreads-budget';
import { GoodreadsRobots } from '../modules/recommendations/lists/goodreads-robots';
import { GoodreadsSimilarClient, GoodreadsSimilarService } from '../modules/recommendations/providers/goodreads-similar.client';
import { discoverListsConfig } from '../modules/recommendations/lists/list.config';
import type { Vote } from '../modules/recommendations/pipeline/pick-scoring';
import type { ReadingRow } from '../modules/recommendations/pipeline/seed-selection';
import { AudibleSimilarClient } from '../modules/recommendations/providers/audible-similar.client';
import { DiscoverSourceError } from '../modules/recommendations/providers/discover-source';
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
import { historyAt, NEWEST_FOLD, stalledBooks, TUNING_FOLDS } from './discover-eval';
import { awardYearsAt, listsAt, offlineAudible, runEval } from './discover-eval-run';
import { FileDiscoverCache } from './discover-file-cache';

const USAGE = `Usage:
  preview-discover.ts                     list readers
  preview-discover.ts <userId>            preview picks
  preview-discover.ts <userId> --eval     check the ranking against later reading
  preview-discover.ts --awards            preview award results
Options:
  --audible-domain=com     catalog domain, for a database without provider settings
  --as-of=YYYY-MM-DD       use only the reading up to the end of that day
  --cache-dir=<dir>        keep Audible and Goodreads answers as files there, with no expiry
                          evaluation reads saved Audible answers only
  --folds=old|all          with --eval: old (default) runs the two older folds, for tuning; all adds the newest`;
const MAX_USER_ID = 2_147_483_647;
const STALLED_SHOWN = 20;
const DROP_REASONS: SuggestionDropReason[] = ['known', 'started series', 'language', 'adult or edition', 'no first book'];

class PreviewInputError extends Error {}

interface PreviewOptions {
  userId?: number;
  domain?: string;
  awards: boolean;
  evaluate: boolean;
  allFolds: boolean;
  cacheDir?: string;
  asOf?: Date;
}

function parseAsOf(value: string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const date = new Date(`${value}T23:59:59.999Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new PreviewInputError('Give --as-of as a date such as 2026-06-30.');
  }
  if (value > new Date().toISOString().slice(0, 10)) throw new PreviewInputError('--as-of cannot be in the future.');
  return date;
}

function previewArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        'audible-domain': { type: 'string' },
        awards: { type: 'boolean' },
        eval: { type: 'boolean' },
        'cache-dir': { type: 'string' },
        folds: { type: 'string' },
        'as-of': { type: 'string' },
      },
    });
  } catch {
    throw new PreviewInputError(USAGE);
  }
}

function previewOptions(): PreviewOptions {
  const { positionals, values } = previewArgs();
  const [id, extra] = positionals;
  const userId = id === undefined ? undefined : Number(id);
  if (extra !== undefined || (userId !== undefined && (!/^\d+$/.test(id) || userId < 1 || userId > MAX_USER_ID))) {
    throw new PreviewInputError(USAGE);
  }

  const { 'audible-domain': domain, 'cache-dir': cacheDir, folds } = values;
  if (domain !== undefined && normalizeAudibleDomain(domain) !== domain) {
    throw new PreviewInputError('Use an Audible domain suffix such as com or co.uk.');
  }
  const asOf = parseAsOf(values['as-of']);
  const awards = values.awards === true;
  const evaluate = values.eval === true;
  if (awards && (id !== undefined || domain !== undefined)) throw new PreviewInputError(USAGE);
  if (userId === undefined && (evaluate || asOf || cacheDir !== undefined)) throw new PreviewInputError(USAGE);
  if (cacheDir === '' || (folds !== undefined && (!evaluate || !['old', 'all'].includes(folds)))) throw new PreviewInputError(USAGE);
  return { userId, domain, awards, evaluate, allFolds: folds === 'all', cacheDir, asOf };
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
  for (const { seed, position, voice = seed, source } of votes) {
    const entry = voices.get(voice.rank) ?? { title: voice.title, voters: new Map<string, number[]>() };
    const voter = source === 'goodreads' ? `${seed.title} (Goodreads)` : seed.title;
    const positions = entry.voters.get(voter) ?? [];
    positions.push(position + 1);
    entry.voters.set(voter, positions);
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
    console.log(`${label}. ${seed.title} by ${seed.authors.join(', ')} | weight ${seed.weight.toFixed(2)}`);
  }
  for (const { seed, matched } of (result.state === 'ready' && result.disliked) || []) {
    console.log(`Disliked${matched ? '' : ', unmatched'}: ${seed.title} by ${seed.authors.join(', ')} | weight ${seed.weight.toFixed(2)}`);
  }
  if (result.state === 'ready') {
    const byAsin = new Map(picks.map((pick) => [pick.title.asin, pick]));
    for (const section of result.sections) {
      console.log(`\n${section.title}`);
      for (const [index, item] of section.items.entries()) {
        const pick = byAsin.get(item.audibleId ?? '');
        const parts = [`  ${index + 1}. ${item.title} by ${item.authors.join(', ')}`];
        if (pick) {
          parts.push(
            `score ${pick.score.toFixed(1)} (similar ${pick.parts.similar.toFixed(2)}, genre ${pick.parts.genre.toFixed(2)}, rating ${pick.parts.rating.toFixed(2)}, lists ${pick.parts.curated.toFixed(2)})`,
            pick.lane ?? 'genre unknown',
          );
        }
        if (item.reason.kind === 'seeds') {
          const { seedTitle, otherSeedCount } = item.reason;
          const reason = otherSeedCount ? `${seedTitle} (+${otherSeedCount} other ${otherSeedCount === 1 ? 'voice' : 'voices'})` : seedTitle;
          parts.push(`because you read ${reason}`);
        } else if (item.reason.kind === 'list') {
          parts.push(item.reason.listTitle);
        }
        if (pick?.votes.length) parts.push(`Voting voices ${formatVotingVoices(pick.votes)}`);
        console.log(parts.join(' | '));
      }
    }
  }

  console.log(`\nRows read: ${rowsRead} | Reported seeds: ${seeds.length} | Seeds matched: ${seeds.filter(({ matched }) => matched).length}`);
  console.log(`Distinct suggestions before filtering (Audible IDs): ${suggestions.size}`);
  console.log(`Distinct suggestions after filtering (Audible IDs): ${retained} | Distinct picks (works): ${picks.length}`);
  console.log(`Dropped by reason (Audible IDs): ${[...dropped].map(([reason, count]) => `${reason}=${count}`).join(', ')}`);
}

function printStalled(rows: ReadingRow[], now: Date): void {
  const stalled = stalledBooks(rows, now);
  const open = rows.filter(({ status }) => status === 'reading' || status === 'on_hold').length;
  console.log(`\nStalled: ${stalled.length} of ${open} open books have had no reading session for 60 days. This has no effect on the picks.`);
  for (const { title, lastActiveAt } of stalled.slice(0, STALLED_SHOWN)) {
    console.log(`  ${lastActiveAt?.toISOString().slice(0, 10) ?? 'no date   '}  ${title}`);
  }
}

/** The preview can run on a database from before the award tables, and then the picks go without them. */
async function readAwardYears(db: NodePgDatabase<typeof schema>): Promise<AwardCatalogYear[]> {
  const store = new AwardStoreRepository(db);
  const parts = await Promise.allSettled([store.latestCatalog(), store.historyCatalog()]);
  if (parts.some(({ status }) => status === 'rejected')) console.log('Some award years could not be read, so award mentions are incomplete.');
  return parts.flatMap((part) => (part.status === 'fulfilled' ? part.value : []));
}

async function readLists(db: NodePgDatabase, config: ProviderConfigService, historical: boolean): Promise<StoredList[]> {
  const store = new ListStoreRepository(db, config, new GuardianClient(discoverListsConfig()));
  try {
    return await (historical ? store.forEvaluation() : store.current());
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'cause' in error && (error.cause as { code?: string })?.code === '42P01') {
      console.log('The preview database has no stored Discover lists.');
      return [];
    }
    throw error;
  }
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
    { search: (params, keys) => metadata.search(params, keys, { directive: { policy: 'bypass', allowFallback: false } }) },
    new MetadataPreferencesService(db, new MetadataPreferenceResolver()),
    registry,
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
  const { userId, domain, awards, evaluate, allFolds, cacheDir, asOf } = previewOptions();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new PreviewInputError('Set DATABASE_URL to the preview database.');
  const pgConfig = createPostgresClientConfig(databaseUrl);
  if (!pgConfig.database) throw new PreviewInputError('DATABASE_URL must name the preview database.');
  console.log(`Database: ${JSON.stringify(pgConfig.database)}`);

  Logger.overrideLogger(false);
  const pool = new Pool({ ...pgConfig, max: 1, options: '-c default_transaction_read_only=on' });
  try {
    const db = drizzle(pool, { schema });
    const catalogDb = drizzle(pool);
    if (awards) {
      await previewAwards(db);
      return;
    }
    if (userId === undefined) {
      await listReaders(db);
      return;
    }

    const metadataConfig = new ProviderConfigService(db);
    const providerConfig = domain === undefined ? metadataConfig : { getConfig: () => Promise.resolve({ audible: { enabled: true, domain } }) };
    const now = asOf ?? new Date();
    const allRows = await new DiscoverReadingRepository(db).readingRows(userId);
    const [awardYears, lists] = await Promise.all([readAwardYears(db), readLists(catalogDb, metadataConfig, evaluate || asOf !== undefined)]);
    const directory = cacheDir ?? (evaluate ? join(tmpdir(), 'bookorbit-discover-eval') : undefined);
    const cache =
      directory === undefined
        ? new MemoryDiscoverCache()
        : new FileDiscoverCache(directory, evaluate ? new DiscoverStoreRepository(catalogDb) : undefined);
    if (evaluate) {
      const { audible } = await providerConfig.getConfig();
      if (!audible.enabled) throw new PreviewInputError('Audible is off in this database. Pass --audible-domain=com.');
      console.log(`Reading saved Audible and Goodreads answers from ${directory} and the preview database.`);
      const folds = allFolds ? [...TUNING_FOLDS, NEWEST_FOLD] : [...TUNING_FOLDS];
      const { client, assertComplete } = offlineAudible();
      const titles = new DiscoverTitlesService(client, cache);
      await runEval({
        rows: allRows,
        titles,
        goodreads: new GoodreadsSimilarService(cache),
        domain: audible.domain,
        awardYears,
        lists,
        now,
        folds,
        assertComplete,
      });
      printStalled(historyAt(allRows, now), now);
      return;
    }

    const rows = asOf ? historyAt(allRows, asOf) : allRows;
    const mentions = indexAwardMentions(awardYearsAt(awardYears, now));
    const titles = new DiscoverTitlesService(new AudibleSimilarClient(), cache);
    const budget = new GoodreadsBudget(undefined, undefined, undefined, Infinity);
    const goodreads = new GoodreadsSimilarService(
      cache,
      new GoodreadsSimilarClient(budget, new GoodreadsRobots(budget)),
      async () => {
        try {
          return (await metadataConfig.getConfig()).goodreads.enabled;
        } catch (error) {
          if (
            domain !== undefined &&
            typeof error === 'object' &&
            error !== null &&
            'cause' in error &&
            (error.cause as { code?: string })?.code === '42P01'
          )
            return true;
          throw error;
        }
      },
      true,
    );
    const builder = new DiscoverBuilderService(
      { readingRows: () => Promise.resolve(rows) },
      titles,
      providerConfig,
      { lookup: () => Promise.resolve(mentions) },
      { current: () => Promise.resolve(asOf ? listsAt(lists, asOf) : lists) },
      undefined,
      goodreads,
    );
    const suggestions = new Map<string, SuggestionDropReason | null>();
    let rowsRead = 0;
    const result = await builder.build(
      userId,
      [],
      {
        onRowsRead: (count) => (rowsRead = count),
        onSuggestion: ({ asin }, reason) => {
          if (reason === null || !suggestions.has(asin)) suggestions.set(asin, reason);
        },
      },
      now,
    );

    printPreview(result, rowsRead, suggestions);
    printStalled(rows, now);
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  if (error instanceof PreviewInputError || error instanceof DiscoverSourceError) console.error(error.message);
  else console.error('Discover preview failed. On a database copy without app_settings, pass --audible-domain=com.');
  process.exitCode = 1;
});
