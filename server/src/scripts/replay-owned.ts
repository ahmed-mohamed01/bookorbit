import { normalizeAudibleDomain } from '../common/utils/metadata-provider-hosts.utils';
import { unitsOf } from '../modules/recommendations/candidates/library-lists.service';
import {
  hasWon,
  isLoved,
  isReaderLink,
  placed,
  praiseCount,
  withReviewScore,
  type JudgedPick,
} from '../modules/recommendations/picking/taste-placing';
import type { Judgement, TasteJudge } from '../modules/recommendations/picking/taste-judge';
import type { TasteBuild } from '../modules/recommendations/picking/taste-picks.service';
import { unitKey } from '../modules/recommendations/pipeline/anchors';
import { dismissalFilter } from '../modules/recommendations/pipeline/dismissed-work';
import { opensItsSeries, primarySeries } from '../modules/recommendations/pipeline/pick-filter';
import { comparePicks, type Candidate, type Pick as DiscoverPick } from '../modules/recommendations/pipeline/pick-scoring';
import { sameWork, seriesToken, workKey, type WorkRef } from '../modules/recommendations/pipeline/work-identity';
import type { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import type { DiscoverTitle } from '../modules/recommendations/providers/audible-similar.client';
import { sameSeries, type TasteBook } from '../modules/recommendations/tastes/taste-books';
import { fitTo, passMark, type FitBook } from '../modules/recommendations/tastes/taste-fit';
import type { SavedData } from './replay-saved';

export type OwnMark = 'owned' | 'read' | 'dismissed';
type TasteGround = NonNullable<TasteBuild['by']>;

export interface OwnBook {
  candidate: Candidate;
  mark: OwnMark;
}

export interface TasteTop {
  taste: string;
  books: { title: string; author: string; asin: string; score: number; fit: number; mark: number; own: OwnMark | null; speaks: string[] }[];
}

const TOP_BOOKS = 300;

/** Every book and series the reader has or turned down, each once, under the name its record is saved by. */
export async function ownBooks(
  { reader, library, config }: SavedData,
  titles: DiscoverTitlesService,
  books: readonly TasteBook[],
): Promise<OwnBook[]> {
  const region = normalizeAudibleDomain(config.audible.domain);
  const isDismissed = dismissalFilter(reader.dismissed);
  const speakers = new Map(books.map((book) => [unitKey(book), book]));
  const storeTitle = async (work: WorkRef & { seriesName?: string | null; audibleId?: string | null }, names: WorkRef): Promise<DiscoverTitle> => {
    const match = await titles.matchTitle({ ...work, audibleId: work.audibleId ?? null }, region);
    const series = match && !opensItsSeries(match) ? primarySeries(match)?.asin : null;
    const found = (series ? (await titles.firstInSeries(series, region))[0] : undefined) ?? match ?? unsold(work);
    return { ...found, title: names.title, authors: names.authors };
  };
  const own: OwnBook[] = [];
  const add = (title: DiscoverTitle, mark: OwnMark) => {
    if (own.some(({ candidate }) => candidate.title.asin === title.asin || sameWork(candidate.title, title))) return;
    own.push({ candidate: { title, votes: [], against: [] }, mark });
  };
  for (const { key, volumes, read } of unitsOf(library, reader.rows, reader.liked, books)) {
    const names = speakers.get(key) ?? volumes[0];
    add(await storeTitle(volumes[0], names), isDismissed(names) ? 'dismissed' : read ? 'read' : 'owned');
  }
  for (const work of reader.dismissed) add(await storeTitle(work, work), 'dismissed');
  return own;
}

/** A book Audible is not known to sell. */
function unsold({ title, authors, seriesName }: WorkRef & { seriesName?: string | null }): DiscoverTitle {
  return {
    asin: `own:${workKey({ title, authors })}`,
    title,
    subtitle: null,
    authors,
    language: 'english',
    series: seriesName ? [{ asin: null, name: seriesName, index: '1' }] : [],
    coverUrl: null,
    year: null,
    description: null,
    adult: false,
    deliveryType: null,
    ratingCount: 0,
    rating: null,
    genres: [],
  };
}

type OwnJudgement = Judgement & { marks?: number[] };

/** Judges each book by the tastes as they are without it and its series. */
export function withoutItself(judge: TasteJudge, { tastes, fit }: TasteGround): TasteJudge {
  const cores = tastes.map(({ core }) => core.flatMap(({ key }) => fit.books.get(key) ?? []));
  const markOf = ({ marks }: OwnJudgement, taste: number) => marks?.[taste] ?? judge.tastes[taste].mark;
  const changed: Pick<TasteJudge, 'judge' | 'passes' | 'over'> = {
    judge: (book: FitBook) => {
      const judgement = judge.judge(book);
      if (!judgement) return null;
      const left = cores.map((core) => core.filter((other) => other.key !== book.key && !sameSeries(other, book)));
      const marks = left.map((core, taste) => (core.length === cores[taste].length ? judge.tastes[taste].mark : passMark(core, fit.scale)));
      const fits = left.map((core, taste) => (core.length === cores[taste].length ? judgement.fits[taste] : fitTo(core, book, fit.scale)));
      return { ...judgement, fits, marks };
    },
    passes: (judgement: Judgement, taste: number) => (judgement.fits[taste] ?? -Infinity) >= markOf(judgement, taste),
    over: (judgement: Judgement) => {
      const over = tastes.flatMap(({ hidden }, taste) =>
        !hidden && changed.passes(judgement, taste) ? [judgement.fits[taste]! - markOf(judgement, taste)] : [],
      );
      return over.length ? Math.max(...over) : null;
    },
  };
  return Object.assign(Object.create(judge) as TasteJudge, changed);
}

/** Every taste's own ranking, though a book is in several of them. A series stands in each once. */
export function tasteTops(
  by: TasteGround,
  picks: readonly DiscoverPick[],
  authorPenalty: (title: DiscoverTitle) => number,
  marks: ReadonlyMap<string, OwnMark>,
): TasteTop[] {
  const judged = picks.flatMap((pick): JudgedPick[] => {
    const { judgement, named = [], won = false, bonus } = by.evidence.get(pick.title) ?? {};
    const works = [pick.title, ...named];
    return judgement
      ? [
          {
            pick,
            judgement,
            sources: by.sourcesOf(works),
            communitySources: by.communitySourcesOf(works),
            won: won || hasWon(pick),
            ...(bonus && { bonus }),
          },
        ]
      : [];
  });
  return by.tastes.map(({ name }, taste) => {
    const alone = Object.assign(Object.create(by.judge) as TasteJudge, {
      passes: (judgement: Judgement, index: number) => index === taste && by.judge.passes(judgement, index),
    });
    const seen = new Set<string>();
    const books = judged
      .flatMap((one) => placed(one, alone, by.members, authorPenalty, by.ratingBars) ?? [])
      .sort((a, b) => comparePicks(a.pick, b.pick))
      .filter(({ pick: { title } }) => {
        const series = seriesToken(primarySeries(title)?.name ?? '');
        const id = series ? `${series}|${title.authors[0]}` : workKey(title);
        return !seen.has(id) && !!seen.add(id);
      })
      .slice(0, TOP_BOOKS)
      .map((one) => ({ ...one, pick: withReviewScore(one.pick, one.bonus) }))
      .sort((a, b) => comparePicks(a.pick, b.pick))
      .map((one) => {
        const { pick, judgement, won } = one;
        const sources = praiseCount(one);
        return {
          title: pick.title.title,
          author: pick.title.authors[0] ?? '',
          asin: pick.title.asin,
          score: pick.score,
          fit: judgement.fits[taste]!,
          mark: (judgement as OwnJudgement).marks?.[taste] ?? by.judge.tastes[taste].mark,
          own: marks.get(workKey(pick.title)) ?? null,
          speaks: [
            ...new Set(pick.votes.filter(isReaderLink).map(({ seed }) => `like ${seed.title}`)),
            ...(won ? ['won an award'] : []),
            ...(sources ? [`${sources} sources`] : []),
            ...(isLoved(pick, by.ratingBars[taste]) ? ['loved by listeners'] : []),
          ],
        };
      });
    return { taste: name, books };
  });
}
