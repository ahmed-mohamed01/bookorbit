import { indexAwardMentions } from '../modules/recommendations/awards/award-mentions.service';
import type { AwardCatalogYear } from '../modules/recommendations/awards/award-year';
import { AWARDS } from '../modules/recommendations/awards/award.config';
import { DiscoverBuilderService } from '../modules/recommendations/discover-builder.service';
import type { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import type { StoredList } from '../modules/recommendations/lists/list-store.repository';
import { bookLane, FICTION_CATEGORIES, NONFICTION_CATEGORIES } from '../modules/recommendations/pipeline/genre-lane';
import { comparePicks, type BuiltSection } from '../modules/recommendations/pipeline/pick-scoring';
import { knownBooks, type ReadingRow } from '../modules/recommendations/pipeline/seed-selection';
import { sameWork, seriesToken, type WorkRef } from '../modules/recommendations/pipeline/work-identity';
import { normalizeDiscoverAsin, type AudibleSimilarClient, type DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import type { GoodreadsSimilarService } from '../modules/recommendations/providers/goodreads-similar.client';
import { DiscoverSourceError } from '../modules/recommendations/providers/discover-source';
import {
  FOLD_DAYS,
  foldCut,
  historyAt,
  largestSharedDay,
  marks,
  measure,
  NEWEST_FOLD,
  newStarts,
  recall,
  totals,
  type EvalTarget,
  type FoldResult,
  type MethodResult,
} from './discover-eval';
import { baselineRanking } from './discover-eval-baseline';

type Titles = Pick<DiscoverTitlesService, 'matchSeed' | 'similarTo' | 'firstInSeries' | 'readerTitles'> &
  Partial<Pick<DiscoverTitlesService, 'matchTitle'>>;

export const EVAL_CACHE_MISS = 'The Audible cache is incomplete. Evaluation uses only saved answers.';

export function offlineAudible(): {
  client: Pick<AudibleSimilarClient, 'products' | 'search' | 'similar' | 'seriesBooks'>;
  assertComplete: () => void;
} {
  let incomplete = false;
  const assertComplete = () => {
    if (incomplete) throw new DiscoverSourceError(EVAL_CACHE_MISS, 'source');
  };
  const missing = (): Promise<never> => {
    incomplete = true;
    return Promise.reject(new DiscoverSourceError(EVAL_CACHE_MISS, 'source'));
  };
  return { client: { products: missing, search: missing, similar: missing, seriesBooks: missing }, assertComplete };
}

export interface EvalInput {
  rows: ReadingRow[];
  titles: Titles;
  domain: string;
  awardYears: AwardCatalogYear[];
  lists?: StoredList[];
  goodreads?: Pick<GoodreadsSimilarService, 'forSeeds'>;
  now: Date;
  folds: number[];
  print?: (line: string) => void;
  assertComplete?: () => void;
}

/** Only the awards given by then, going by the month each is usually given in. */
export function awardYearsAt(years: AwardCatalogYear[], cut: Date): AwardCatalogYear[] {
  const months = new Map(AWARDS.map(({ id, month }) => [id, month]));
  return years.filter(({ awardId, year }) => Date.UTC(year, months.get(awardId) ?? 12, 1) <= cut.getTime());
}

export function listsAt(lists: StoredList[], cut: Date): StoredList[] {
  // A yearly list without a precise date could have appeared at any point in that year.
  return lists.filter(({ publishedAt, year }) =>
    publishedAt ? Date.parse(publishedAt) < cut.getTime() : year !== null && year < cut.getUTCFullYear(),
  );
}

/** Passes lookups on, and keeps count of those that failed and of the categories the reader's own books are in. */
function observed(titles: Titles) {
  const seen = { failures: 0, wanted: new Set<string>(), genres: new Map<string, string[]>() };
  const counted = async <T>(answer: Promise<T>): Promise<T> => {
    try {
      return await answer;
    } catch (error) {
      if (error instanceof DiscoverSourceError) seen.failures++;
      throw error;
    }
  };
  const lookups: Titles = {
    ...(titles.matchTitle && { matchTitle: (work, domain) => counted(titles.matchTitle!(work, domain)) }),
    matchSeed: (seed, domain) => counted(titles.matchSeed(seed, domain)),
    similarTo: (asin, domain) => counted(titles.similarTo(asin, domain)),
    firstInSeries: (asin, domain) => counted(titles.firstInSeries(asin, domain)),
    readerTitles: async (asins, domain) => {
      const found = await counted(titles.readerTitles(asins, domain));
      for (const asin of asins) seen.wanted.add(normalizeDiscoverAsin(asin) ?? asin);
      for (const [asin, { genres }] of found) seen.genres.set(asin, [...new Set(genres.map(([name]) => name))]);
      return found;
    },
  };
  return { seen, lookups };
}

function repeatedSeries(sections: BuiltSection[]): string[] {
  const names = sections.filter(({ kind }) => kind === 'for_you').flatMap(({ items }) => items.flatMap(({ seriesName }) => seriesName ?? []));
  const tokens = names.map(seriesToken);
  return [...new Set(names.filter((_, index) => tokens.indexOf(tokens[index]) !== index))];
}

function knownPicks(history: ReadingRow[], titles: (WorkRef & { audibleId: string | null })[]): string[] {
  const { works } = knownBooks(history);
  return [
    ...new Set(
      titles
        .filter((title) => works.some((work) => (title.audibleId && work.audibleId === title.audibleId) || sameWork(work, title)))
        .map(({ title }) => title),
    ),
  ];
}

const place = (rank: number | null) => (rank === null ? '-' : String(rank)).padStart(4);
const day = (date: Date) => date.toISOString().slice(0, 10);

function summary(name: string, results: MethodResult[]): string {
  const { targets, listed, top60, top20 } = totals(results);
  const share = `${(recall({ targets, listed, top60, top20 }) * 100).toFixed(1)}%`;
  return `  ${name.padEnd(22)} in any list ${listed}/${targets} | recall@60 ${top60}/${targets} (${share}) | hits@20 ${top20}`;
}

function laneShares(result: MethodResult): string {
  const total = [...result.lanes.values()].reduce((sum, count) => sum + count, 0);
  return [...result.lanes]
    .sort((a, b) => b[1] - a[1])
    .map(([lane, count]) => `${lane} ${Math.round((count / total) * 100)}%`)
    .join(', ');
}

function printDates(targets: EvalTarget[], print: (line: string) => void): void {
  const shared = largestSharedDay(targets);
  print('\nStatus and rating dates of imported books may be wrong, which puts books on the wrong side of a cut.');
  print(shared ? `${shared.count} of ${targets.length} targets share one finish date, ${shared.day}.` : 'There are no targets.');
  print("The similar lists are today's, not those of the cut dates, which flatters every method alike.");
}

export async function runEval({
  rows,
  titles,
  domain,
  awardYears,
  lists = [],
  goodreads,
  now,
  folds,
  print = console.log,
  assertComplete,
}: EvalInput): Promise<FoldResult[]> {
  const { seen, lookups } = observed(titles);
  const results: (FoldResult & { byRatings: MethodResult })[] = [];
  const everyTarget: EvalTarget[] = [];

  for (const daysAgo of folds) {
    const cut = foldCut(now, daysAgo);
    const history = historyAt(rows, cut);
    const targets = newStarts(rows, cut);
    everyTarget.push(...targets);

    const mentions = indexAwardMentions(awardYearsAt(awardYears, cut));
    const curated = listsAt(lists, cut);
    const suggestions: DiscoverTitle[] = [];
    const builder = new DiscoverBuilderService(
      { readingRows: () => Promise.resolve(history) },
      lookups,
      { getConfig: () => Promise.resolve({ audible: { enabled: true, domain } }) },
      { lookup: () => Promise.resolve(mentions) },
      { current: () => Promise.resolve(curated) },
      undefined,
      goodreads,
    );
    const built = await builder.build(0, [], { onSuggestion: (title) => suggestions.push(title) }, cut).finally(assertComplete);
    const picks = built.state === 'ready' ? [...built.picks].sort(comparePicks) : [];
    const before = await baselineRanking(history, lookups, domain).finally(assertComplete);

    const named = curated.flatMap(({ books, details }) =>
      books.map(({ title, authors, seriesName }, index) => ({
        title,
        authors,
        asin: details[index]?.audibleId,
        series: seriesName ? [{ name: seriesName }] : [],
      })),
    );
    const considered = [...suggestions, ...named];
    const current = measure(targets, picks, considered);
    const baseline = measure(
      targets,
      before.picks.map(({ title }) => ({ title, lane: bookLane(title) })),
      before.suggestions,
    );
    const byRatings = measure(
      targets,
      [...picks].sort((a, b) => b.title.ratingCount - a.title.ratingCount || comparePicks(a, b)),
      considered,
    );
    results.push({
      daysAgo,
      current,
      baseline,
      byRatings,
      knownPicks: knownPicks(history, [
        ...picks.map(({ title }) => ({ ...title, audibleId: title.asin })),
        ...(built.state === 'ready' ? built.sections.flatMap(({ items }) => items) : []),
      ]),
      repeatedSeries: repeatedSeries(built.state === 'ready' ? built.sections : []),
    });

    print(`\nCut ${day(cut)}, ${daysAgo} days ago: ${history.length} books known, ${targets.length} new starts in the next ${FOLD_DAYS} days`);
    print(summary('This ranking', [current]));
    print(summary('The one it replaces', [baseline]));
    print(summary('Rating count alone', [byRatings]));
    print(`  Genres in the top 60    ${laneShares(current) || 'none'}`);
    print(`  Before                  ${laneShares(baseline) || 'none'}`);
    print('  Place, place before, target');
    for (const [index, target] of targets.entries()) {
      const note = current.ranks[index] !== null ? '' : current.listed[index] ? ' (in a list, then filtered out)' : ' (in no list)';
      print(`  ${place(current.ranks[index])} ${place(baseline.ranks[index])}  ${target.title} by ${target.authors.join(', ')}${note}`);
    }
  }

  print(`\nPooled over ${folds.length} folds`);
  print(
    summary(
      'This ranking',
      results.map(({ current }) => current),
    ),
  );
  print(
    summary(
      'The one it replaces',
      results.map(({ baseline }) => baseline),
    ),
  );
  print(
    summary(
      'Rating count alone',
      results.map(({ byRatings }) => byRatings),
    ),
  );
  printDates(everyTarget, print);

  print('\nMarks');
  const verdicts = marks(results);
  for (const { name, passed, detail } of verdicts) print(`  ${passed ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
  const passed = verdicts.every((mark) => mark.passed);
  if (folds.includes(NEWEST_FOLD)) print(`  Overall: ${passed ? 'PASS' : 'FAIL'}`);
  else print(`  So far: ${passed ? 'PASS' : 'FAIL'}. The newest fold was not run. Run --folds=all once, when tuning is done.`);

  if (seen.failures) print(`\n${seen.failures} Audible lookups failed, so the numbers are incomplete. Run it again: answers so far are kept.`);
  const categories = new Map<string, number>();
  for (const name of [...seen.genres.values()].flat()) categories.set(name, (categories.get(name) ?? 0) + 1);
  print(`\nAudible's top categories among the finished books (${seen.genres.size} of ${seen.wanted.size} Audible IDs answered)`);
  for (const [name, count] of [...categories].sort((a, b) => b[1] - a[1])) {
    const group = FICTION_CATEGORIES.has(name)
      ? 'fiction'
      : NONFICTION_CATEGORIES.has(name)
        ? 'nonfiction'
        : 'NOT LISTED in genre-lane.ts, counts as other';
    print(`  ${String(count).padStart(4)}  ${name}: ${group}`);
  }
  return results;
}
