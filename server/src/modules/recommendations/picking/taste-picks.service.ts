import { Injectable, Logger, Optional } from '@nestjs/common';

import { chunk } from '../../../common/utils/batch.utils';
import { queryFailureReason } from '../../../common/utils/db-error.utils';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { AwardMentionsService } from '../awards/award-mentions.service';
import { communityListSources, recommendedSources, savedCommunityLists } from '../browse/highly-recommended';
import { CandidateTitles, vectorBook, type CandidateBook } from '../candidates/candidate-titles.service';
import { LibraryListsService } from '../candidates/library-lists.service';
import { FeelReadError, FeelService, type QueuedFeelBook } from '../feel/feel.service';
import { reviewBonus, type ReviewBonus } from '../my-reviews/review-bonus';
import { ListStoreRepository } from '../lists/list-store.repository';
import { dismissalFilter, type DismissedWork } from '../pipeline/dismissed-work';
import type { LikedWork } from '../pipeline/liked-work';
import {
  comparePicks,
  recentlyFinished,
  type BuiltItem,
  type BuiltSection,
  type Candidate,
  type Pick,
  type SeedList,
} from '../pipeline/pick-scoring';
import type { ReadingRow, Seed } from '../pipeline/seed-selection';
import { verdictOf } from '../pipeline/taste-pool';
import { authorToken, sameWork, workKey, type WorkRef } from '../pipeline/work-identity';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { MIN_FOR_YOU_PICKS } from '../discover.constants';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import { BookVectorsService } from '../tastes/book-vectors.service';
import { CommonnessService, type PlacedBook } from '../tastes/commonness.service';
import { ReaderTastesService, type FitBooks, type WorkedTastes } from '../tastes/reader-tastes.service';
import { amongWorks, sameSeries, type TasteBook } from '../tastes/taste-books';
import type { FitBook } from '../tastes/taste-fit';
import { withinLimit, type SavedTaste, type TasteWork } from '../tastes/taste-identity';
import { shelvesOf } from '../tastes/taste-shelves';
import { TasteSettingsService } from '../tastes/taste-settings.service';
import { Turns } from '../tastes/turns';
import { latelyBooks, latelyBonus, latelySections } from './lately';
import { isTasteRow } from './taste-row-ids';
import { JUDGE_PAGE, MAX_FILLED_PICKS, MIN_SOURCES } from './picking-constants';
import { likedSeedLists, listedBooks, takeListed } from './library-candidates';
import { TasteJudge, type Judgement } from './taste-judge';
import { TasteMembers } from './taste-members';
import { hasWon, type JudgedPick } from './taste-placing';
import { tasteRatingBars } from './taste-rating-bar';
import { tasteRows, type TasteRows, type TasteRowsInput } from './taste-rows';
import { tasteSeedPasses, type SeedPass } from './taste-seeds';

type Dismissal = DismissedWork & { createdAt?: Date | null };

/** One reader's build while picks are made by taste. */
export interface TasteBuild {
  readonly userId: number;
  readonly now: Date;
  readonly rows: ReadingRow[];
  readonly worked: WorkedTastes;
  readonly liked: LikedWork[];
  readonly useLately: boolean;
  readonly isDismissed: (work: DismissedWork) => boolean;
  /** Null when the reader has no taste to pick by yet, and the build then ranks as it does without them. */
  readonly by: TasteGround | null;
}

/** What a reader's picks are compared with. */
interface TasteGround {
  tastes: SavedTaste[];
  members: TasteMembers;
  fit: FitBooks;
  /** By the title object of each candidate that came from the scan or was found in it. */
  evidence: Map<DiscoverTitle, Evidence>;
  recent: SeedList[];
  lately: (FitBook | undefined)[];
  /** The library's liked books, as starting books after the build's own. */
  library: SeedList[];
  judge: TasteJudge;
  /** The disliked books that were only dismissed. */
  dismissed: ReadonlySet<TasteBook>;
  sourcesOf: ReturnType<typeof recommendedSources>;
  communitySourcesOf: ReturnType<typeof communityListSources>;
  ratingBars: ReturnType<typeof tasteRatingBars>;
  reviewBonus?: ReviewBonus;
}

interface Evidence {
  named: WorkRef[];
  won: boolean;
  judgement: Judgement | null;
  bonus?: number;
}

export interface PlacedPicks extends TasteRows {
  /** The picks for the record queue: those that wait for a record first, then those known from a blurb, then the rest. */
  queue: Pick[];
}

type RowsInput = Omit<TasteRowsInput, 'judged' | 'judge' | 'members' | 'recent' | 'dismissed' | 'ratingBars'>;

/** Picks books by the kinds of book a reader likes, once an admin has turned that on. */
@Injectable()
export class TastePicksService {
  private readonly logger = new Logger(TastePicksService.name);

  constructor(
    private readonly settings: TasteSettingsService,
    private readonly tastes: ReaderTastesService,
    private readonly feel: FeelService,
    private readonly vectors: BookVectorsService,
    private readonly commonness: CommonnessService,
    private readonly candidates: CandidateTitles,
    private readonly lists: ListStoreRepository,
    private readonly awards: AwardMentionsService,
    private readonly store: DiscoverStoreRepository,
    @Optional() private readonly library?: LibraryListsService,
  ) {}

  /**
   * Works the tastes out before anything is chosen by them. Null while picks are not made by taste. `allRows` holds the
   * dismissed books too, as one the reader also rated low counts as rated.
   */
  async begin(
    userId: number,
    rows: ReadingRow[],
    liked: LikedWork[],
    dismissed: Dismissal[],
    now: Date,
    allRows: ReadingRow[] = rows,
    useLately = true,
  ): Promise<TasteBuild | null> {
    // A failed read fails the build, which keeps the saved page. It must not read as off.
    if (!(await this.settings.read()).enabled) return null;
    const worked = await this.logged({ userId }, 'workOut', () => this.tastes.workOut(userId, rows, liked, dismissed, now, true));
    if (!worked) return null;
    const isDismissed = dismissalFilter(dismissed);
    const by = await this.logged({ userId }, 'ground', () => this.ground(worked, onlyDismissed(worked.books, dismissed, allRows), rows, liked));
    return {
      userId,
      now,
      rows,
      worked,
      liked,
      isDismissed,
      useLately,
      by,
    };
  }

  /** The starting books, so that each shown taste has its own among them. */
  seedPasses({ by }: TasteBuild, eligible: readonly Seed[], accepted: readonly SeedList[]): SeedPass[] | undefined {
    if (!by) return undefined;
    return tasteSeedPasses(
      eligible,
      accepted,
      by.members,
      by.tastes.flatMap(({ hidden }, taste) => (hidden ? [] : [taste])),
    );
  }

  /**
   * Adds the books on the saved lists of the library's books, then the award and list books that suit a taste, or that
   * enough sources praise. `offerable` holds the build's own rules on what may be offered. One page of books is held at a time. Null when it failed and the reader has no picks to
   * keep: the build then ranks as it does without tastes.
   */
  async gather(
    build: TasteBuild,
    candidates: Candidate[],
    lists: SeedList[],
    disliked: SeedList[],
    offerable: (title: DiscoverTitle, named?: () => boolean) => boolean,
    ownTitles: Iterable<DiscoverTitle> = [],
  ): Promise<Candidate[] | null> {
    const { by } = build;
    if (!by) return candidates;
    return this.logged(build, 'gather', async () => {
      by.recent = recentlyFinished(lists, build.now);
      const recent = build.useLately ? latelyBooks(build.rows, build.isDismissed, build.now) : [];
      if (recent.length) {
        const books = recent.map((row) => ({ ...row, row, key: workKey(row) }));
        const startedAt = Date.now();
        const fit = await this.tastes.fitBooks(books, build.worked.sample).catch((error: unknown) => {
          if (error instanceof FeelReadError) throw error;
          this.failed(build.userId, 'latelyBooks', startedAt, error, 'Could not read recent books');
          return null;
        });
        const points = books.map(({ key }) => fit?.books.get(key));
        if (points.filter((point) => point?.point.readers && point.point.known !== 'blurb').length >= 2) by.lately = points;
        if (by.lately.length) by.recent.sort((a, b) => Number((b.seed.rating ?? 0) >= 4) - Number((a.seed.rating ?? 0) >= 4));
      }
      by.judge = judgeOf(by, build.worked.books);
      const [storedLists, community, mentions] = await Promise.all([
        this.lists.browse(build.now),
        savedCommunityLists(this.lists, this.store, build.now),
        this.awards.lookup(),
      ]);
      const sourcesOf = (by.sourcesOf = recommendedSources(storedLists, mentions));
      const communitySourcesOf = (by.communitySourcesOf = communityListSources(community));
      const isNamed = (title: DiscoverTitle) => sourcesOf([title]).length > 0 || communitySourcesOf([title]) > 0;
      const known = new KnownTitles(candidates);
      const output = [...candidates];
      const saved = (await this.library?.forReader(build.userId, build.rows, build.liked, build.worked.books)) ?? [];
      const rated = [...ownTitles, ...lists.map(({ match }) => match), ...saved.map(({ from }) => from), ...candidates.map(({ title }) => title)];
      const knownRatings = new Set(rated.filter(({ rating, ratingCount }) => rating !== null && ratingCount > 0).map(workKey));
      const missingRatings = new Set(by.tastes.flatMap(({ core, also }) => [...core, ...also].map(workKey)).filter((key) => !knownRatings.has(key)));
      const savedRatings = missingRatings.size ? await this.library?.titlesOf([...missingRatings]) : undefined;
      by.ratingBars = tasteRatingBars(by.tastes, [...rated, ...(savedRatings?.values() ?? [])]);
      await this.addListed(
        by,
        saved,
        lists,
        disliked,
        (title) => offerable(title, () => isNamed(title)),
        (added) => {
          output.push(added);
          known.add(added);
        },
        known,
      );
      await this.candidates.scan(
        async (page) => {
          const wanted = page.flatMap((book) => {
            const existing = known.find(book.title);
            const { title, named } = book;
            return existing || offerable(title, () => named.some((work) => sameWork(work, title)) || isNamed(title)) ? [{ book, existing }] : [];
          });
          const { judged } = await this.judge(
            build,
            by,
            wanted.map(({ book }) => book),
          );
          for (const { book, existing } of wanted) {
            const evidence = { named: book.named, won: book.wins > 0, judgement: null, ...judged.get(book.title) };
            if (existing) {
              by.evidence.set(existing.title, joined(by.evidence.get(existing.title), evidence));
              continue;
            }
            // Another page may hold the same book under a title that is not quite the same.
            if (!evidence.judgement) continue;
            if (by.judge.over(evidence.judgement) === null && sourcesOf([book.title, ...book.named]).length < MIN_SOURCES) continue;
            const added: Candidate = { title: book.title, votes: [], against: placesOf(book, disliked) };
            output.push(added);
            known.add(added);
            by.evidence.set(added.title, evidence);
          }
        },
        build.now,
        storedLists,
      );
      return output;
    });
  }

  /** Books without a record come in too: they are asked for one, and wait until then. */
  private async addListed(
    by: TasteGround,
    saved: Awaited<ReturnType<LibraryListsService['forReader']>>,
    lists: SeedList[],
    disliked: SeedList[],
    offerable: (title: DiscoverTitle) => boolean,
    add: (candidate: Candidate) => void,
    known: KnownTitles,
  ): Promise<void> {
    const seeds = likedSeedLists(saved, lists);
    by.library = seeds.map(({ seedList }) => seedList);
    for (const page of chunk(listedBooks(saved, seeds, lists), JUDGE_PAGE)) {
      const titles = await this.library!.titlesOf(page.map(({ key }) => key));
      for (const listed of page) {
        const title = titles.get(listed.key);
        const added = title && takeListed(listed, title, known.find(title), offerable);
        if (added) add({ ...added, against: placesOf({ title: added.title }, disliked) });
      }
    }
  }

  /**
   * The rows, and every pick that suits a taste. Null when too few do to be worth a page, or when it failed and the reader
   * has no picks to keep: the build then ranks as it does without tastes.
   */
  async place(build: TasteBuild, picks: Pick[], input: RowsInput): Promise<PlacedPicks | null> {
    const { by, userId } = build;
    if (!by) return null;
    const startedAt = Date.now();
    this.logger.debug(`[discover.taste_picks] [start] userId=${userId} candidates=${picks.length} tastes=${by.tastes.length} - picking by taste`);
    return this.logged(build, 'place', async () => {
      const { waiting, blurbs } = await this.judgeRest(build, by, picks);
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
      const found = judged.length
        ? tasteRows({
            ...input,
            dismissed: build.isDismissed,
            lists: [...input.lists, ...by.library],
            judged,
            judge: by.judge,
            members: by.members,
            ratingBars: by.ratingBars,
            recent: by.recent,
          })
        : null;
      const rows = found && found.picks.length >= MIN_FOR_YOU_PICKS ? found : null;
      const fits = judged.filter(({ judgement }) => by.judge.over(judgement) !== null).length;
      this.logger.log(
        `[discover.taste_picks] [end] userId=${userId} durationMs=${Date.now() - startedAt} candidates=${picks.length} known=${judged.length} waiting=${waiting.size} fits=${fits} backed=${found?.picks.length ?? 0} rows=${rows?.sections.length ?? 0} - ${rows ? 'picked by taste' : 'too few suit a taste, so ranking as without them'}`,
      );
      if (!rows) return null;
      const need = (pick: Pick) => (waiting.has(pick) ? 0 : blurbs.has(pick) ? 1 : 2);
      const best = new Map(rows.picks.map((pick) => [pick.title, pick]));
      const queue = picks.map((pick) => best.get(pick.title) ?? pick).map((pick, index) => ({ pick, need: need(picks[index]) }));
      const sections = build.useLately
        ? await this.orderLately(rows.sections, build.rows, build.isDismissed, build.now, undefined, build.worked.sample, rows.lately).catch(
            (error: unknown) => {
              if (error instanceof FeelReadError) throw error;
              this.failed(build.userId, 'latelyRows', startedAt, error, 'Could not order by recent reading');
              return rows.sections;
            },
          )
        : rows.sections;
      const boosted = by.lately.length
        ? rows.picks
            .map((pick) => {
              const bonus = latelyBonus(by.evidence.get(pick.title)?.judgement?.lately ?? []);
              return bonus > 0 ? { ...pick, score: pick.score + 100 * bonus } : pick;
            })
            .sort(comparePicks)
        : rows.picks;
      return {
        ...rows,
        picks: boosted,
        sections,
        queue: queue.sort((a, b) => a.need - b.need || comparePicks(a.pick, b.pick)).map(({ pick }) => pick),
      };
    });
  }

  async reorderSaved(
    sections: BuiltSection[],
    readRows: () => Promise<ReadingRow[]>,
    dismissed: Dismissal[],
    now: Date,
    progressAt: ReadonlyMap<number, Date>,
  ): Promise<BuiltSection[]> {
    if (!sections.some(({ id }) => isTasteRow(id))) return sections;
    const { enabled, model } = await this.settings.get();
    if (!enabled || !model) return sections;
    const rows = await readRows();
    const sample = () => this.commonness.savedSample(model);
    return this.orderLately(sections, rows, dismissalFilter(dismissed), now, progressAt, sample).catch((error: unknown) => {
      if (!(error instanceof FeelReadError)) throw error;
      this.logger.warn(
        `[discover.taste_picks] [fail] step=reorder errorClass=${error.name} error="${sanitizeLogValue(error.message)}" - Could not reorder the saved picks`,
      );
      return sections;
    });
  }

  private async orderLately(
    sections: BuiltSection[],
    rows: ReadingRow[],
    dismissed: (work: DismissedWork) => boolean,
    now: Date,
    progressAt?: ReadonlyMap<number, Date>,
    sample?: WorkedTastes['sample'],
    extra: BuiltItem[] = [],
  ): Promise<BuiltSection[]> {
    const recent = latelyBooks(rows, dismissed, now, progressAt);
    if (!recent.length) return sections;
    const works = new Map<string, TasteWork>();
    const add = (work: WorkRef & { seriesName?: string | null; audibleId: string | null }) => {
      const key = workKey(work);
      if (!works.has(key)) works.set(key, { ...work, key, seriesName: work.seriesName ?? null });
    };
    for (const row of recent) add(row);
    for (const section of sections) {
      if (section.kind === 'list' || section.kind === 'award' || section.kind === 'series') continue;
      for (const item of section.items) {
        add(item);
        if (section.kind === 'because_you_read' && item.seed) add(item.seed);
      }
    }
    for (const item of extra) add(item);
    const fit = await this.tastes.fitBooks([...works.values()], sample);
    return fit ? latelySections(sections, recent, fit, extra) : sections;
  }

  /** Last, so that the books the build itself asked for are ahead in the queue. */
  async finish({ worked, rows }: TasteBuild, queued: readonly QueuedFeelBook[]): Promise<void> {
    await this.tastes.queueMissing(worked, rows, queued);
  }

  private async ground(
    { tastes: saved, books, sample, reviews }: WorkedTastes,
    dismissed: ReadonlySet<TasteBook>,
    rows: ReadingRow[],
    liked: LikedWork[],
  ): Promise<TasteGround | null> {
    const tastes = withinLimit(saved?.tastes ?? []);
    if (!tastes.some(({ hidden }) => !hidden)) return null;
    const own = new Set(books.map(({ key }) => key));
    const others = tastes.flatMap(({ core }) => core.filter(({ key }) => !own.has(key)));
    const fit = await this.tastes.fitBooks([...books, ...others], sample, reviews);
    if (!fit) return null;
    if (!tastes.some(({ hidden, core }) => !hidden && core.some(({ key }) => fit.books.has(key)))) return null;
    const bonus = reviews && (await reviewBonus(reviews, rows, liked, this.feel, this.vectors));
    const by = {
      tastes,
      ...(bonus && { reviewBonus: bonus }),
      members: new TasteMembers(
        tastes,
        books.filter(({ verdict }) => verdict > 0),
      ),
      fit,
      evidence: new Map<DiscoverTitle, Evidence>(),
      recent: [],
      lately: [],
      library: [],
      dismissed,
      sourcesOf: () => [],
      communitySourcesOf: () => 0,
      ratingBars: [],
    };
    return { ...by, judge: judgeOf(by, books) };
  }

  /** Judges the picks the scan did not. A pick that cannot be judged yet waits: it has no record, or no vectors. */
  private async judgeRest(build: TasteBuild, by: TasteGround, picks: Pick[]): Promise<{ waiting: Set<Pick>; blurbs: Set<Pick> }> {
    const waiting = new Set<Pick>();
    const blurbs = new Set<Pick>();
    let toFill = MAX_FILLED_PICKS;
    const open = picks.filter(({ title }) => !by.evidence.get(title)?.judgement).sort(comparePicks);
    for (const page of chunk(open, JUDGE_PAGE)) {
      const works = page.map(({ title }) => title);
      const [records, profiles] = await Promise.all([this.feel.recordsStrict(works), this.feel.profilesStrict(works)]);
      const known = page.flatMap((pick) => {
        const key = workKey(pick.title);
        const record = records.get(key);
        if (!record) {
          waiting.add(pick);
          return [];
        }
        // Its description is all that is known, which is not enough to place it.
        if (record.known === 'blurb') {
          blurbs.add(pick);
          return [];
        }
        return [{ pick, title: pick.title, ...vectorBook({ work: pick.title, title: pick.title }, record), profile: profiles.get(key) ?? null }];
      });
      const first = await this.judge(build, by, known);
      const judged = new Map(first.judged);
      let { unread } = first;
      if (toFill > 0 && unread.length) {
        const missing = new Set((await this.vectors.missing(unread)).slice(0, toFill).map(({ work }) => workKey(work)));
        const filling = unread.filter(({ work }) => missing.has(workKey(work)));
        toFill -= filling.length;
        if (filling.length) {
          await this.vectors.fill(filling);
          const filled = await this.judge(build, by, filling);
          for (const [title, evidence] of filled.judged) judged.set(title, evidence);
          unread = [...unread.filter((book) => !filling.includes(book)), ...filled.unread];
        }
      }
      for (const [title, evidence] of judged) by.evidence.set(title, joined(by.evidence.get(title), { named: [], won: false, ...evidence }));
      for (const { pick } of unread) waiting.add(pick);
    }
    return { waiting, blurbs };
  }

  /** `unread` holds the books without vectors. */
  private async judge<T extends PlacedBook & { title: DiscoverTitle }>(
    { worked: { sample, reviews } }: TasteBuild,
    { judge, reviewBonus }: TasteGround,
    books: T[],
  ): Promise<{ judged: Map<DiscoverTitle, { judgement: Judgement; bonus?: number }>; unread: T[] }> {
    const judged = new Map<DiscoverTitle, { judgement: Judgement; bonus?: number }>();
    const unread: T[] = [];
    const shared = books.length && reviewBonus?.needsVectors ? await this.vectors.load(books) : undefined;
    const placed = reviews ? books.map((book) => ({ ...book, review: reviews.of(book.work) })) : books;
    const points = books.length
      ? (await this.commonness.forFit(placed, async (asked) => shared ?? this.vectors.load(asked), sample))?.points
      : undefined;
    const turns = new Turns();
    for (const book of books) {
      const { work, title, seriesName, record } = book;
      const key = workKey(work);
      const point = points?.get(key);
      const judgement = point && judge.judge({ key, seriesName, authors: work.authors, point, shelves: shelvesOf(record, title.genres.flat()) });
      if (judgement) {
        const bonus = reviewBonus?.score(record, shared?.get(key));
        judged.set(title, { judgement, ...(bonus && { bonus }) });
      } else if (!point) unread.push(book);
      await turns.yield();
    }
    return { judged, unread };
  }

  private async logged<T>({ userId }: globalThis.Pick<TasteBuild, 'userId'>, step: string, run: () => Promise<T>): Promise<T | null> {
    const startedAt = Date.now();
    try {
      return await run();
    } catch (error) {
      const keeps = await this.hasPicks(userId);
      this.failed(
        userId,
        step,
        startedAt,
        error,
        keeps ? 'Could not pick by taste, so the saved picks stay' : 'Could not pick by taste, so ranking as without tastes',
      );
      if (keeps) throw error;
      return null;
    }
  }

  private async hasPicks(userId: number): Promise<boolean> {
    try {
      return !!(await this.store.getState(userId))?.sections?.length;
    } catch {
      return true;
    }
  }

  private failed(userId: number, step: string, startedAt: number, error: unknown, message = 'Could not pick by taste'): void {
    const detail = queryFailureReason(error) ?? (error instanceof Error ? error.message : String(error));
    this.logger.warn(
      `[discover.taste_picks] [fail] userId=${userId} step=${step} durationMs=${Date.now() - startedAt} errorClass=${error instanceof Error ? error.name : 'UnknownError'} error="${sanitizeLogValue(detail)}" - ${message}`,
    );
  }
}

/** The disliked books that were dismissed, and neither rated low nor given up on. */
function onlyDismissed(books: readonly TasteBook[], dismissed: readonly Dismissal[], rows: readonly ReadingRow[]): Set<TasteBook> {
  const turnedDown = amongWorks(dismissed);
  const low = amongWorks(rows.filter((row) => (verdictOf(row) ?? 0) < 0));
  return new Set(books.filter((book) => book.verdict < 0 && turnedDown(book) && !low(book)));
}

function judgeOf({ tastes, fit, recent, dismissed, lately }: Omit<TasteGround, 'judge'>, books: readonly TasteBook[]): TasteJudge {
  const fitted = (book: TasteBook): FitBook[] => [fit.books.get(book.key) ?? []].flat();
  // Another volume may speak for the series of a book just finished.
  const speaker = ({ seed }: SeedList) =>
    books.find(({ key }) => key === workKey(seed)) ?? books.find((book) => sameWork(book, seed) || sameSeries(book, seed));
  return new TasteJudge(
    tastes,
    books.filter((book) => book.verdict < 0 && !dismissed.has(book)).flatMap(fitted),
    recent.map((list) => speaker(list)?.key ?? null),
    fit.books,
    fit.scale,
    [...dismissed].flatMap(fitted),
    lately,
  );
}

function joined(known: Evidence | undefined, found: Evidence): Evidence {
  if (!known) return found;
  const { judgement, bonus } = known.judgement ? known : found;
  return { named: [...known.named, ...found.named], won: known.won || found.won, judgement, ...(bonus && { bonus }) };
}

function placesOf({ title }: globalThis.Pick<CandidateBook, 'title'>, disliked: readonly SeedList[]): Candidate['against'] {
  return disliked.flatMap(({ seed, similar }) =>
    similar.flatMap((book, position) => (title.asin === book.asin || sameWork(title, book) ? [{ seed, position }] : [])),
  );
}

/** Finds a candidate by its store ID or as the same work. */
class KnownTitles {
  private readonly byAsin = new Map<string, Candidate>();
  private readonly byAuthor = new Map<string, Candidate[]>();

  constructor(candidates: readonly Candidate[]) {
    for (const candidate of candidates) this.add(candidate);
  }

  add(candidate: Candidate): void {
    const { asin, authors } = candidate.title;
    if (!this.byAsin.has(asin)) this.byAsin.set(asin, candidate);
    for (const author of new Set(authors.map(authorToken).filter(Boolean))) {
      const own = this.byAuthor.get(author);
      if (own) own.push(candidate);
      else this.byAuthor.set(author, [candidate]);
    }
  }

  find(title: DiscoverTitle): Candidate | undefined {
    return (
      this.byAsin.get(title.asin) ??
      title.authors.flatMap((author) => this.byAuthor.get(authorToken(author)) ?? []).find((candidate) => sameWork(candidate.title, title))
    );
  }
}
