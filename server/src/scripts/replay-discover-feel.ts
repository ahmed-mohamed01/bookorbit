import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import * as schema from '../db/schema';
import { indexAwardMentions } from '../modules/recommendations/awards/award-mentions.service';
import { AwardStoreRepository } from '../modules/recommendations/awards/award-store.repository';
import { DiscoverBuilderService } from '../modules/recommendations/discover-builder.service';
import { DiscoverReadingRepository } from '../modules/recommendations/discover-reading.repository';
import { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import type { FeelService } from '../modules/recommendations/feel/feel.service';
import { GoodreadsBudget } from '../modules/recommendations/lists/goodreads-budget';
import { GoodreadsRobots } from '../modules/recommendations/lists/goodreads-robots';
import { GuardianClient } from '../modules/recommendations/lists/guardian.client';
import { discoverListsConfig } from '../modules/recommendations/lists/list.config';
import { ListStoreRepository } from '../modules/recommendations/lists/list-store.repository';
import { FEEL_VERSION, type FeelProfile } from '../modules/recommendations/pipeline/feel';
import { workKey, type WorkRef } from '../modules/recommendations/pipeline/work-identity';
import { AudibleSimilarClient } from '../modules/recommendations/providers/audible-similar.client';
import { GoodreadsReaderListsService } from '../modules/recommendations/providers/goodreads-reader-lists.service';
import { GoodreadsSimilarClient, GoodreadsSimilarService } from '../modules/recommendations/providers/goodreads-similar.client';
import type { RedditThreadsService } from '../modules/recommendations/threads/reddit-threads.service';
import type { ThreadBook } from '../modules/recommendations/threads/thread-books';
import { ProviderConfigService } from '../modules/metadata-preferences/provider-config.service';
import { FileDiscoverCache } from './discover-file-cache';
import { assertReplayDatabase, REPLAY_DATABASE, replayPoolConfig } from './replay-database';
import { holdOut, showOwned } from './replay-hold-out';
import { onlyAudible } from './replay-lookups';
import { printSide } from './replay-report';

const USAGE = `Usage: replay-discover-feel.ts <userId> --cache-dir=<dir> [--shown=20] [--fetch-lists]
       replay-discover-feel.ts <userId> --hold-out[=30] [--shown=10] [--checks=<path>] [--json=<path>] [--lookups=<dir>|--kept-lookups=<dir>]
       replay-discover-feel.ts <userId> --show-owned [--shown=10] [--json=<path>] [--kept-lookups=<dir>] [--rate=<title>=<1-10>] [--reviews=<path>]
Reads only the test copy, ${REPLAY_DATABASE} on localhost:5432, and never writes to it.
The first form builds one reader's picks twice, as today and with feel ranking on, and prints both. Feel profiles, Reddit
threads and Goodreads similar books and reader lists are read from what is saved. With --fetch-lists, missing Goodreads
pages are fetched into the cache directory first, one request a minute, so that run takes a while.
The second hides each of the reader's newest liked series in turn, with all read since, and shows where it is placed with
feel off, with feel on and by taste. It makes no request at all: what is not saved counts as not found. With
--lookups, a missing Audible lookup is asked for, one at a time, and its answer kept in that folder; all else stays refused.
--kept-lookups reads that folder and asks for nothing.
The third builds the present page by taste with the reader's own books allowed in it, each marked owned, read or dismissed.
--rate gives one of them a rating for that run only.
--reviews compares the page with and without a JSON file of saved review answers, with no requests or output files.`;
const DEFAULT_HELD_OUT = 30;

interface Options {
  userId: number;
  cacheDir: string;
  shown: number;
  fetchLists: boolean;
  exportPicks?: string;
  /** How many series to hide; null for the first form. */
  heldOut: number | null;
  json?: string;
  checks?: string;
  lookups?: string;
  keptLookups?: string;
  ownShown: boolean;
  rate?: string;
  reviews?: string;
}

function options(): Options {
  const { positionals, values } = parseArgs({
    // parseArgs has no option whose value may be left out.
    args: process.argv.slice(2).map((arg) => (arg === '--hold-out' ? `--hold-out=${DEFAULT_HELD_OUT}` : arg)),
    allowPositionals: true,
    options: {
      'cache-dir': { type: 'string' },
      shown: { type: 'string' },
      'fetch-lists': { type: 'boolean' },
      'export-picks': { type: 'string' },
      'hold-out': { type: 'string' },
      json: { type: 'string' },
      checks: { type: 'string' },
      lookups: { type: 'string' },
      'kept-lookups': { type: 'string' },
      'show-owned': { type: 'boolean' },
      rate: { type: 'string' },
      reviews: { type: 'string' },
    },
  });
  const cacheDir = values['cache-dir'];
  const heldOut = values['hold-out'] === undefined ? null : Number(values['hold-out']);
  const userId = Number(positionals[0]);
  const ownShown = values['show-owned'] === true;
  const shown = Number(values.shown ?? (heldOut === null && !ownShown ? 20 : 10));
  const misplaced = ownShown
    ? heldOut !== null || !!cacheDir || values['fetch-lists'] || values['export-picks'] || values.checks !== undefined || values.lookups !== undefined
    : heldOut === null
      ? !cacheDir || values.json !== undefined || values.checks !== undefined || values.lookups !== undefined || values['kept-lookups'] !== undefined
      : !!cacheDir || values['fetch-lists'] || values['export-picks'];
  const misplacedReviews = values.reviews !== undefined && (!ownShown || values.json !== undefined);
  if (
    misplaced ||
    misplacedReviews ||
    (values.rate !== undefined && !ownShown) ||
    [userId, shown, heldOut ?? 1].some((count) => !Number.isInteger(count) || count < 1)
  )
    throw new Error(USAGE);
  return {
    userId,
    cacheDir: cacheDir ?? '',
    shown,
    fetchLists: values['fetch-lists'] === true,
    exportPicks: values['export-picks'],
    heldOut,
    json: values.json,
    checks: values.checks,
    lookups: values.lookups,
    keptLookups: values['kept-lookups'],
    ownShown,
    rate: values.rate,
    reviews: values.reviews,
  };
}

/** The builds are given no client that sends requests. This stops one that is ever added by mistake. */
function refuseRequests(exceptAudible: boolean): void {
  globalThis.fetch = exceptAudible
    ? onlyAudible(globalThis.fetch)
    : () => Promise.reject(new Error('No request may be made while series are held out'));
}

async function main(): Promise<void> {
  const { userId, cacheDir, shown, fetchLists, exportPicks, heldOut, json, checks, lookups, keptLookups, ownShown, rate, reviews } = options();
  const poolConfig = replayPoolConfig(process.env.DATABASE_URL);
  Logger.overrideLogger(process.env.REPLAY_LOG ? ['warn', 'error'] : false);
  const pool = new Pool(poolConfig);
  try {
    await assertReplayDatabase(pool);
    const db = drizzle(pool, { schema });
    if (ownShown) {
      refuseRequests(false);
      await showOwned(db, { userId, shown, json, keptLookups, rate, reviews });
      return;
    }
    if (heldOut !== null) {
      refuseRequests(lookups !== undefined);
      await holdOut(db, { userId, holdOut: heldOut, shown, json, checks, lookups, keptLookups });
      return;
    }
    const plainDb = drizzle(pool);
    const store = new DiscoverStoreRepository(plainDb);
    const dismissals = await store.dismissals(userId);
    const cache = new FileDiscoverCache(cacheDir, store);
    const config = new ProviderConfigService(db);
    const now = new Date();
    const rows = await new DiscoverReadingRepository(db).readingRows(userId);
    const lists = await new ListStoreRepository(plainDb, config, new GuardianClient(discoverListsConfig())).current();
    const awardStore = new AwardStoreRepository(db);
    const mentions = indexAwardMentions([...(await awardStore.latestCatalog()), ...(await awardStore.historyCatalog())]);
    const titles = new DiscoverTitlesService(new AudibleSimilarClient(), cache);
    const budget = new GoodreadsBudget(undefined, undefined, undefined, Infinity);
    const client = new GoodreadsSimilarClient(budget, new GoodreadsRobots(budget));
    const goodreadsOn = async () => (await config.getConfig()).goodreads.enabled;
    const goodreads = new GoodreadsSimilarService(cache, fetchLists ? client : undefined, goodreadsOn, true);

    let profileReads = 0;
    let profilesFound = 0;
    const feel: Pick<FeelService, 'profiles' | 'queue' | 'rankingEnabled' | 'ratings' | 'matching' | 'switchedOff'> = {
      matching: () => Promise.resolve(true),
      switchedOff: () => Promise.resolve(false),
      rankingEnabled: () => Promise.resolve(true),
      queue: () => Promise.resolve(0),
      ratings: async (works: WorkRef[]) => {
        const saved = await store.getMany<{ rating?: { rating: number; count: number } | null }>('feel', 'v1', [...new Set(works.map(workKey))]);
        return new Map([...saved].flatMap(([key, { rating }]) => (rating ? [[key, rating] as const] : [])));
      },
      profiles: async (works: WorkRef[]) => {
        const keys = [...new Set(works.map(workKey))];
        const saved = await store.getMany<{ profile: FeelProfile | null }>('feel', 'v1', keys);
        const found = new Map([...saved].flatMap(([key, { profile }]) => (profile?.version === FEEL_VERSION ? [[key, profile] as const] : [])));
        profileReads += keys.length;
        profilesFound += found.size;
        return found;
      },
    };
    const threads: Pick<RedditThreadsService, 'forAnchors'> = {
      forAnchors: async (anchors) => {
        const saved = await store.getMany<{ books: ThreadBook[] }>('feel', 'threads', anchors.map(workKey));
        return new Map([...saved].map(([key, { books }]) => [key, books]));
      },
    };
    const build = (withFeel: boolean) =>
      new DiscoverBuilderService(
        { readingRows: () => Promise.resolve(rows) },
        titles,
        config,
        { lookup: () => Promise.resolve(mentions) },
        { current: () => Promise.resolve(lists) },
        undefined,
        goodreads,
        withFeel ? feel : undefined,
        withFeel ? new GoodreadsReaderListsService(cache, fetchLists ? client : undefined, goodreadsOn, true) : undefined,
        withFeel ? threads : undefined,
      ).build(userId, dismissals, {}, now);

    const before = printSide('Today', await build(false), shown);
    const on = await build(true);
    const after = printSide('Feel ranking on', on, shown);
    if (exportPicks && on.state === 'ready') {
      const best = [...on.picks].sort((a, b) => b.score - a.score);
      writeFileSync(
        exportPicks,
        JSON.stringify({
          picks: best.map(({ title }) => ({ title: title.title, authors: title.authors, audibleId: title.asin })),
          seeds: on.seeds.map(({ seed }) => ({ title: seed.title, authors: seed.authors, audibleId: seed.audibleId })),
        }),
      );
    }
    const kept = after.filter((key) => before.includes(key)).length;
    console.log(`\nShown picks kept: ${kept} of ${after.length}. Feel profiles found: ${profilesFound} of ${profileReads} books asked.`);
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Replay failed');
  process.exitCode = 1;
});
