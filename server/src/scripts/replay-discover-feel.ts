import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { createPostgresClientConfig } from '../db/postgres-connection-config';
import * as schema from '../db/schema';
import { indexAwardMentions } from '../modules/recommendations/awards/award-mentions.service';
import { AwardStoreRepository } from '../modules/recommendations/awards/award-store.repository';
import { DiscoverBuilderService, type BuildResult } from '../modules/recommendations/discover-builder.service';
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

const USAGE = `Usage: replay-discover-feel.ts <userId> --cache-dir=<dir> [--shown=20] [--fetch-lists]
Builds one reader's picks twice from a read-only database, as today and with feel ranking on, and prints both.
Feel profiles, Reddit threads and Goodreads similar books and reader lists are read from what is saved. With --fetch-lists,
missing Goodreads pages are fetched into the cache directory first, one request a minute, so that run takes a while.`;

type ReadyResult = Extract<BuildResult, { state: 'ready' }>;

function options(): { userId: number; cacheDir: string; shown: number; fetchLists: boolean; exportPicks?: string } {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { 'cache-dir': { type: 'string' }, shown: { type: 'string' }, 'fetch-lists': { type: 'boolean' }, 'export-picks': { type: 'string' } },
  });
  const userId = Number(positionals[0]);
  const shown = Number(values.shown ?? 20);
  if (!Number.isInteger(userId) || userId < 1 || !values['cache-dir'] || !Number.isInteger(shown) || shown < 1) throw new Error(USAGE);
  return { userId, cacheDir: values['cache-dir'], shown, fetchLists: values['fetch-lists'] === true, exportPicks: values['export-picks'] };
}

function signalText(item: ReadyResult['sections'][number]['items'][number]): string {
  const [signal] = item.signals ?? [];
  if (!signal) return item.reason.kind === 'seeds' ? `because ${item.reason.seedTitle}` : item.reason.kind;
  if (signal.kind === 'feel') return `feel ${signal.traits.join('+')} like ${signal.seedTitle}`;
  if (signal.kind === 'comparison') return `${signal.by} compares to ${signal.seedTitle}`;
  if (signal.kind === 'shared_lists') return `${signal.count} ${signal.from} with ${signal.seedTitle}`;
  return 'seedTitle' in signal ? `${signal.kind} ${String(signal.seedTitle)}` : signal.kind;
}

function printSide(label: string, result: BuildResult, shown: number): string[] {
  console.log(`\n=== ${label} ===`);
  if (result.state !== 'ready') {
    console.log(`State: ${result.state}`);
    return [];
  }
  const keys: string[] = [];
  const picks = new Map(result.picks.map((pick) => [pick.title.asin, pick]));
  for (const section of result.sections) {
    console.log(`\n${section.title}`);
    for (const [index, item] of section.items.slice(0, shown).entries()) {
      keys.push(`${section.title}:${item.workKey}`);
      const pick = picks.get(item.audibleId ?? '');
      const match = pick?.feelMatch;
      const feel = match
        ? ` | score ${pick.score.toFixed(1)}, feel ${match.part.toFixed(2)}${match.anchor ? ` near ${match.anchor.title} (${(match.similarity ?? 0).toFixed(2)})` : ' unknown'}`
        : pick
          ? ` | score ${pick.score.toFixed(1)}`
          : '';
      const rated = pick?.tasteRating
        ? ` | hardcover ${pick.tasteRating.rating.toFixed(2)} (${pick.tasteRating.count}) -> your scale ${pick.parts.rating.toFixed(2)}`
        : '';
      console.log(`  ${index + 1}. ${item.title} by ${item.authors.join(', ')} | ${signalText(item)}${feel}${rated}`);
    }
  }
  return keys;
}

async function main(): Promise<void> {
  const { userId, cacheDir, shown, fetchLists, exportPicks } = options();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Set DATABASE_URL.');
  const pgConfig = createPostgresClientConfig(databaseUrl);
  Logger.overrideLogger(process.env.REPLAY_LOG ? ['warn', 'error'] : false);
  const pool = new Pool({ ...pgConfig, max: 2, options: '-c default_transaction_read_only=on' });
  try {
    const db = drizzle(pool, { schema });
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
    const feel: Pick<FeelService, 'profiles' | 'queue' | 'rankingEnabled' | 'ratings'> = {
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
