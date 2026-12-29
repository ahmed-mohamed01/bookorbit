import { readFileSync, writeFileSync } from 'node:fs';

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { mapWithConcurrency } from '../common/utils/batch.utils';
import { normalizeAudibleDomain } from '../common/utils/metadata-provider-hosts.utils';
import type * as schema from '../db/schema';
import { hasWon } from '../modules/recommendations/picking/taste-placing';
import { OUTSIDE_USUAL_ID, TASTE_HIGHLY_ID, TASTE_ROW_PREFIX } from '../modules/recommendations/picking/taste-row-ids';
import { primarySeries } from '../modules/recommendations/pipeline/pick-filter';
import { comparePicks, type Pick as DiscoverPick } from '../modules/recommendations/pipeline/pick-scoring';
import { shownWorkKey, workKey } from '../modules/recommendations/pipeline/work-identity';
import { AudibleSimilarClient } from '../modules/recommendations/providers/audible-similar.client';
import { FileDiscoverCache, keptAnswers } from './discover-file-cache';
import { FitCheck } from './replay-fit';
import { heldOutSeries, isHidden, rated, readerBefore, tasteOf, type HiddenSeries } from './replay-folds';
import { readReviewFile, replayReviews } from './replay-my-reviews';
import { pairChecks, placeSummary, readChecks, readKind, rowChecks, type PlaceSummary, type ReplayChecks, type ShownBook } from './replay-measures';
import { liveAudible } from './replay-lookups';
import { printSide } from './replay-report';
import { readSaved } from './replay-saved';
import { SavedSources, WHY, type Named, type Why } from './replay-sources';
import { notPlacedBecause, ReplayWays, WAYS, type Way, type WayBuild } from './replay-ways';

const FOLDS_AT_ONCE = 3;
const TOP = 20;
const NO_TASTE = 'No taste';
const ROW_IDS = { tastePrefix: TASTE_ROW_PREFIX, highly: TASTE_HIGHLY_ID, outside: OUTSIDE_USUAL_ID };

export interface HoldOutOptions {
  userId: number;
  holdOut: number;
  shown: number;
  json?: string;
  checks?: string;
  /** Asks for the lookups that are not saved, in place of counting them as not found, and keeps the answers in this folder. */
  lookups?: string;
  /** Reads the answers in this folder and asks for nothing. */
  keptLookups?: string;
}

interface TopFit {
  fits: number;
  fails: number;
  unknown: number;
}

interface FoldWay {
  candidate: boolean;
  place: number | null;
  /** Its best place in one taste's own ranking, which is what that taste's row shows. */
  inTaste: number | null;
  picks: number;
  because: string | null;
  /** Its top picks against the tastes of the full history. */
  top: TopFit;
  /** Whether a record of it is saved. Null when it was not a candidate. */
  record: boolean | null;
  /** A taste way that had no tastes to pick by, and so ranked as without them. */
  withoutTastes: boolean;
}

type PerWay<T> = Record<Way, T>;

interface Fold {
  title: string;
  seriesName: string | null;
  startedAt: string;
  taste: string;
  books: number;
  /** The saved places that name it, and why it was no candidate when no way had it. */
  named: Named;
  why: Why | null;
  ways: PerWay<FoldWay>;
}

function perWay<T>(of: (way: Way) => T): PerWay<T> {
  return Object.fromEntries(WAYS.map((way) => [way, of(way)])) as PerWay<T>;
}

function ordered({ result }: WayBuild): DiscoverPick[] {
  return result.state === 'ready' ? [...result.picks].sort(comparePicks) : [];
}

function sum(tops: readonly TopFit[]): TopFit {
  const total = (part: keyof TopFit) => tops.reduce((count, top) => count + top[part], 0);
  return { fits: total('fits'), fails: total('fails'), unknown: total('unknown') };
}

async function topFit(picks: readonly DiscoverPick[], check: FitCheck): Promise<TopFit> {
  const titles = picks.slice(0, TOP).map(({ title }) => title);
  const judged = await check.judge(titles);
  const count = (fits: boolean | undefined) => titles.filter((title) => judged.get(workKey(title))?.fits === fits).length;
  return { fits: count(true), fails: count(false), unknown: count(undefined) };
}

async function foldWay(build: WayBuild, hidden: HiddenSeries, check: FitCheck): Promise<FoldWay> {
  const isTarget = ({ title }: DiscoverPick) => isHidden(hidden, { ...title, seriesName: primarySeries(title)?.name });
  const picks = ordered(build);
  const found = build.candidates.find(isTarget);
  const index = picks.findIndex(isTarget);
  const asins = new Set(picks.filter(isTarget).map(({ title }) => title.asin));
  const places = build.tops.flatMap(({ books }) => {
    const at = books.findIndex(({ asin }) => asins.has(asin));
    return at < 0 ? [] : [at + 1];
  });
  return {
    candidate: !!found,
    place: index < 0 ? null : index + 1,
    inTaste: places.length ? Math.min(...places) : null,
    picks: picks.length,
    because: found && index < 0 ? notPlacedBecause(build, found) : null,
    top: await topFit(picks, check),
    record: found ? !!(await check.judge([found.title])).get(workKey(found.title))?.record : null,
    withoutTastes: build.way.startsWith('tastes') && !build.taste,
  };
}

async function shownBooks({ result, candidates, taste }: WayBuild, check: FitCheck | null): Promise<ShownBook[]> {
  if (result.state !== 'ready') return [];
  const byAsin = new Map(candidates.map((pick) => [pick.title.asin, pick]));
  const shown = result.sections.flatMap(({ id, title, items }) =>
    items.map((item) => ({ row: id, rowTitle: title, title: item.title, pick: byAsin.get(item.audibleId ?? '') })),
  );
  const judged = await check?.judge(shown.flatMap(({ pick }) => pick?.title ?? []));
  return shown.map(({ pick, ...place }) => ({
    ...place,
    seriesName: (pick && primarySeries(pick.title)?.name) ?? null,
    won: !!pick && (hasWon(pick) || !!taste?.by?.evidence.get(pick.title)?.won),
    store: pick?.title ?? null,
    record: (pick && judged?.get(workKey(pick.title))?.record) ?? null,
    fits: pick && judged?.get(workKey(pick.title))?.fits,
  }));
}

/** The page as it is now. Its rows are checked by the tastes it was made with, and all else by those of the full history. */
async function presentReport(build: WayBuild, ways: ReplayWays, reference: FitCheck, checks: ReplayChecks | null) {
  const by = build.taste?.by;
  const own = await shownBooks(build, by ? new FitCheck(by.tastes, by.fit, ways.measures()) : null);
  const books = (await shownBooks(build, reference)).map((book) => ({ book, kind: readKind(book) }));
  const titles = (works: readonly { title: string }[]) => works.map(({ title }) => title);
  const { result } = build;
  return {
    state: result.state,
    candidates: build.candidates.length,
    picks: ordered(build).length,
    top20: await topFit(ordered(build), reference),
    tastes: by?.tastes.map(({ name, hidden, core, also }) => ({ name, hidden, core: titles(core), also: titles(also) })),
    checks: checks ? [...(by ? pairChecks(checks, by.tastes) : []), ...rowChecks(checks, own, ROW_IDS)] : [],
    unreadKinds: books
      .filter(({ kind }) => kind === 'unread')
      .map(({ book: { row, rowTitle, title, store, record } }) => {
        return { title, row, rowTitle, kind: record?.kind ?? 'no record', genres: [...new Set((store?.genres ?? []).flat())] };
      }),
    unknownKinds: books.filter(({ kind }) => kind === 'unknown').map(({ book: { title, rowTitle } }) => ({ title, rowTitle })),
    rows:
      result.state === 'ready'
        ? result.sections.map(({ id, title, items }) => ({ id, title, items: items.map((item) => ({ title: item.title, authors: item.authors })) }))
        : [],
  };
}

type Present = Awaited<ReturnType<typeof presentReport>>;

function summaries(folds: readonly Fold[]) {
  const findable = folds.filter(({ ways }) => WAYS.some((way) => ways[way].candidate));
  const places = (of: readonly Fold[]) => perWay((way) => placeSummary(of.map(({ ways }) => ways[way].place)));
  const others = folds.flatMap(({ why }) => why ?? []);
  const judged = findable.filter(({ ways }) => WAYS.some((way) => ways[way].record)).length;
  const waiting = findable.length - judged + others.filter((why) => why === 'noRecord' || why === 'notLookedUp').length;
  const tastes = [...new Set(findable.map(({ taste }) => taste))].sort((a, b) => a.localeCompare(b, 'en'));
  const had = (way: Way) => folds.filter(({ ways }) => ways[way].candidate);
  return {
    found: { anyWay: findable.length, of: folds.length, byWay: perWay((way) => had(way).length) },
    /** Named by a source it could be offered from, with and without a record. A candidate without one cannot be judged yet. */
    reach: { judged, notYetJudged: waiting, neverFound: folds.length - judged - waiting },
    /** Of the series each way had as a candidate, those with a record. */
    withRecord: perWay((way) => had(way).filter(({ ways }) => ways[way].record).length),
    notFound: Object.fromEntries([...new Set(others)].map((why) => [why, others.filter((other) => other === why).length])),
    /** Over every hidden series: one that is no candidate counts as last. */
    every: places(folds),
    /** The same by the best place in one taste. Empty for the ways that do not pick by taste. */
    inTaste: perWay((way) => placeSummary(folds.map(({ ways }) => ways[way].inTaste))),
    /** Over the series that were a candidate in any way, so every way answers for the same ones. */
    all: places(findable),
    /** Over the series each way itself had as a candidate. */
    ownCandidates: perWay((way) => places(had(way))[way]),
    byTaste: Object.fromEntries(tastes.map((taste) => [taste, places(findable.filter((fold) => fold.taste === taste))])),
    top20: perWay((way) => sum(folds.map(({ ways }) => ways[way].top))),
    withoutTastes: perWay((way) => folds.filter(({ ways }) => ways[way].withoutTastes).length),
  };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

function summaryLine(way: Way, { series, placed, middle, top20, top50, meanReciprocal }: PlaceSummary): string {
  return `  ${way.padEnd(24)} series ${series}, placed ${placed}, middle place ${middle ?? 'none'}, top 20 ${percent(top20)}, top 50 ${percent(top50)}, mean reciprocal ${meanReciprocal.toFixed(3)}`;
}

function topLine({ fits, fails, unknown }: TopFit): string {
  const judged = fits + fails;
  return `${judged ? percent(fails / judged) : 'none'} fail (${fails} of ${judged} that can be judged), ${unknown} cannot be judged`;
}

function printSummaries(label: string, of: PerWay<PlaceSummary>): void {
  console.log(`\n${label}:`);
  for (const way of WAYS) console.log(summaryLine(way, of[way]));
}

function printFolds(folds: readonly Fold[], total: ReturnType<typeof summaries>): void {
  console.log('\n=== Hidden series, newest first: place each way ===');
  for (const { title, startedAt, taste, books, named, why, ways } of folds) {
    const places = WAYS.map((way) => {
      const { candidate, place, picks, because } = ways[way];
      return `${way}: ${place ? `${place} of ${picks}${ways[way].inTaste ? `, ${ways[way].inTaste} in its taste` : ''}` : candidate ? `not placed (${because})` : 'not a candidate'}`;
    });
    console.log(
      `${startedAt.slice(0, 10)} ${title} [${taste}], ${books} books before\n    ${places.join(' | ')}${why ? `\n    ${WHY[why]}: ${JSON.stringify(named)}` : ''}`,
    );
  }
  const { found } = total;
  console.log(`\nCandidate found: ${found.anyWay} of ${found.of} in any way (${WAYS.map((way) => `${way} ${found.byWay[way]}`).join(', ')})`);
  const { judged, notYetJudged, neverFound } = total.reach;
  console.log(`Found and judged ${judged}, found but not yet judged ${notYetJudged}, never found ${neverFound}`);
  console.log(`Candidates with a record: ${WAYS.map((way) => `${way} ${total.withRecord[way]} of ${found.byWay[way]}`).join(', ')}`);
  for (const [why, count] of Object.entries(total.notFound)) console.log(`Not a candidate in any way, ${count}: ${WHY[why as Why]}`);
  printSummaries('Over every hidden series; one without a place counts as last', total.every);
  printSummaries('The same, by the best place in one taste’s own ranking', total.inTaste);
  printSummaries('Over the series that were a candidate in any way; one without a place counts as last', total.all);
  printSummaries('Over the series each way had as a candidate', total.ownCandidates);
  for (const [taste, ways] of Object.entries(total.byTaste)) printSummaries(taste, ways);
  console.log('\nTop 20 of every fold against the tastes of the full history:');
  for (const way of WAYS) console.log(`  ${way.padEnd(24)} ${topLine(total.top20[way])}`);
  for (const way of WAYS) if (total.withoutTastes[way]) console.log(`${way}: ${total.withoutTastes[way]} folds had no tastes to pick by.`);
}

function printPresent(way: Way, { candidates, picks, top20, checks, unreadKinds, unknownKinds }: Present): void {
  console.log(`\n--- ${way}: present build ---`);
  console.log(`Candidates ${candidates}, picks ${picks}. Top 20: ${topLine(top20)}`);
  for (const { check, pass, detail } of checks) console.log(`  ${pass ? 'PASS' : 'FAIL'} ${check}${detail ? `: ${detail}` : ''}`);
  console.log(`  Kinds the reader does not read: ${unreadKinds.length}. Kind unknown: ${unknownKinds.length}`);
  for (const { title, rowTitle, kind, genres } of unreadKinds) console.log(`    ${title} (${rowTitle}): ${kind}; ${genres.join(', ')}`);
}

type Source = Pick<HoldOutOptions, 'userId' | 'lookups' | 'keptLookups'>;

/** All that is saved, with the library's lists made from it as the background fill would. */
async function opened(db: NodePgDatabase<typeof schema>, { userId, lookups, keptLookups }: Source, now: Date) {
  const startedAt = Date.now();
  const saved = await readSaved(db, userId, now);
  if (keptLookups) {
    for await (const { kind, domain, key, value } of keptAnswers(keptLookups)) saved.answers.add(kind, domain, key, JSON.stringify(value));
  }
  const { tastes, reader } = saved;
  if (!tastes) throw new Error('This reader has no saved tastes.');
  const live = lookups ? { audible: liveAudible(new AudibleSimilarClient()), cache: new FileDiscoverCache(lookups, saved.answers) } : undefined;
  const ways = new ReplayWays(userId, saved, live);
  if (!(await ways.hasMatchModel())) throw new Error('No model to compare books is chosen.');
  const library = await ways.fillLibrary(now);
  console.log(`Read ${reader.rows.length} books, ${saved.library.length} in the library, and the saved answers in ${Date.now() - startedAt} ms.`);
  console.log(`Library: ${library.units} series and single books, ${library.made} lists made now, not saved: ${JSON.stringify(library.missed)}`);
  return { saved, ways, tastes, library };
}

/** The page as it is now, with the reader's own books in the taste rows. Each is judged as if it and its series were not theirs. */
export async function showOwned(
  db: NodePgDatabase<typeof schema>,
  options: Source & Pick<HoldOutOptions, 'shown' | 'json'> & { rate?: string; reviews?: string },
): Promise<void> {
  const now = new Date();
  const { saved, ways } = await opened(db, options, now);
  // In place, as everything here reads the same saved reader.
  if (options.rate) saved.reader.rows = rated(saved.reader.rows, options.rate);
  const own = await ways.ownBooks(now);
  const marks = new Map(own.map(({ candidate, mark }) => [shownWorkKey(candidate.title), mark]));
  const before = await ways.build('tastes carried forward', saved.reader, now, null, own);
  const reviews =
    options.reviews && (await replayReviews(readReviewFile(options.reviews), saved.reader.rows, ways.measures().feel, options.userId, console.log));
  if (reviews) printSide('Without the supplied reviews', before.result, options.shown);
  const { result, tops } = reviews
    ? await new ReplayWays(options.userId, saved, undefined, reviews).build('tastes carried forward', saved.reader, now, null, own)
    : before;
  if (reviews) console.log('With the supplied reviews');
  if (result.state !== 'ready' || !tops.length) throw new Error('No page could be picked by taste.');
  const marked = (mark: string | null | undefined) => (mark ? `[${mark}] ` : '');
  const rows = result.sections.map(({ id, title, items }) => ({
    id,
    title,
    items: items.map((item) => ({ title: item.title, authors: item.authors, own: marks.get(item.workKey) ?? null })),
  }));
  for (const { title, items } of rows) {
    console.log(`\n${title}`);
    for (const [index, item] of items.slice(0, options.shown).entries())
      console.log(`  ${index + 1}. ${marked(item.own)}${item.title} by ${item.authors.join(', ')}`);
  }
  console.log("\n=== Each taste's own ranking ===");
  for (const { taste, books } of tops) {
    console.log(`\n${taste}`);
    for (const [index, { title, author, score, fit, mark, own: kind, speaks }] of books.slice(0, options.shown).entries())
      console.log(
        `  ${index + 1}. ${marked(kind)}${title} by ${author} | score ${score.toFixed(1)}, fit ${fit.toFixed(2)} of ${mark.toFixed(2)} | ${speaks.join('; ')}`,
      );
  }
  if (options.json) writeFileSync(options.json, `${JSON.stringify({ builtAt: now, rows, tops }, null, 2)}\n`);
}

/** Hides each of the reader's newest liked series in turn and looks for where every way of picking puts it. */
export async function holdOut(db: NodePgDatabase<typeof schema>, options: HoldOutOptions): Promise<void> {
  const startedAt = Date.now();
  const checks = options.checks ? readChecks(JSON.parse(readFileSync(options.checks, 'utf8'))) : null;
  const now = new Date();
  const { saved, ways, tastes, library } = await opened(db, options, now);
  const { reader } = saved;

  const books = ways.booksOf(reader, now);
  const measures = ways.measures();
  const own = new Set(books.map(({ key }) => key));
  const others = tastes.tastes.flatMap(({ core }) => core.filter(({ key }) => !own.has(key)));
  const fit = await measures.tastes.fitBooks([...books, ...others]);
  if (!fit) throw new Error('Too few books have vectors to measure a fit.');
  const reference = new FitCheck(tastes.tastes, fit, measures);

  const sources = new SavedSources(saved, normalizeAudibleDomain(saved.config.audible.domain));
  const present = {} as PerWay<Present>;
  for (const way of WAYS) {
    const build = await ways.build(way, reader, now, null);
    printSide(way, build.result, options.shown);
    present[way] = await presentReport(build, ways, reference, checks);
  }

  const { held, undated } = heldOutSeries(books, reader.rows, options.holdOut);
  const folds = await mapWithConcurrency(held, FOLDS_AT_ONCE, async (hidden): Promise<Fold> => {
    const before = readerBefore(reader, hidden);
    const found = {} as PerWay<FoldWay>;
    for (const way of WAYS) found[way] = await foldWay(await ways.build(way, before, hidden.startedAt, hidden), hidden, reference);
    const { title, seriesName } = hidden.book;
    const { named, why } = await sources.why(hidden, before, async (known) => !!(await reference.judge([known])).get(workKey(known))?.record);
    const wasCandidate = WAYS.some((way) => found[way].candidate);
    const taste = tasteOf(tastes.tastes, hidden.book)?.name ?? NO_TASTE;
    return {
      title,
      seriesName,
      startedAt: hidden.startedAt.toISOString(),
      taste,
      books: before.rows.length,
      named,
      why: wasCandidate ? null : why,
      ways: found,
    };
  });

  const summary = summaries(folds);
  printFolds(folds, summary);
  for (const way of WAYS) printPresent(way, present[way]);
  const missed = ways.missed();
  const durationMs = Date.now() - startedAt;
  console.log(
    `\nLiked series without a start date, not hidden: ${undated}. Lookups not saved, ${options.lookups ? 'asked of Audible now' : 'counted as not found'}: ${JSON.stringify(missed)}`,
  );
  console.log(`Took ${Math.round(durationMs / 1000)} s, ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MB in use.`);
  if (options.json) {
    const report = { builtAt: now, tastesBuiltAt: tastes.builtAt, durationMs, undated, missed, library, summary, folds, present };
    writeFileSync(options.json, `${JSON.stringify(report, null, 2)}\n`);
  }
}
