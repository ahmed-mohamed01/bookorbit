import { CandidateTitles } from '../modules/recommendations/candidates/candidate-titles.service';
import type { LibraryVolume } from '../modules/recommendations/candidates/library-units';
import type { DiscoverCache } from '../modules/recommendations/discover-cache';
import { DiscoverBuilderService, type BuildResult } from '../modules/recommendations/discover-builder.service';
import type { DiscoverStoreRepository } from '../modules/recommendations/discover-store.repository';
import { DiscoverTitlesService } from '../modules/recommendations/discover-titles.service';
import { FeelService } from '../modules/recommendations/feel/feel.service';
import type { ReviewReader } from '../modules/recommendations/my-reviews/my-reviews.service';
import { DiscoverOpinionsService } from '../modules/recommendations/opinions/discover-opinions.service';
import { isPoorlyReceived } from '../modules/recommendations/picking/taste-placing';
import type { TasteJudge } from '../modules/recommendations/picking/taste-judge';
import { TastePicksService, type TasteBuild } from '../modules/recommendations/picking/taste-picks.service';
import type { Pick as DiscoverPick } from '../modules/recommendations/pipeline/pick-scoring';
import { selectPool } from '../modules/recommendations/pipeline/taste-pool';
import { authorToken, workKey } from '../modules/recommendations/pipeline/work-identity';
import { GoodreadsReaderListsService } from '../modules/recommendations/providers/goodreads-reader-lists.service';
import { GoodreadsSimilarService } from '../modules/recommendations/providers/goodreads-similar.client';
import { BookVectorsService, type BookVectors, type VectorBook, type VectorFill } from '../modules/recommendations/tastes/book-vectors.service';
import { CommonnessService } from '../modules/recommendations/tastes/commonness.service';
import { ReaderTastesService } from '../modules/recommendations/tastes/reader-tastes.service';
import { tasteBooks, tasteLikes, type TasteBook } from '../modules/recommendations/tastes/taste-books';
import { TasteNamesService } from '../modules/recommendations/tastes/taste-names.service';
import { TasteSettingsService } from '../modules/recommendations/tastes/taste-settings.service';
import type { ReaderTastes, StoredTastes } from '../modules/recommendations/tastes/taste-store.repository';
import type { ThreadBook } from '../modules/recommendations/threads/thread-books';
import { TierSuggestionsService } from '../modules/recommendations/tiers/tier-suggestions.service';
import { isHidden, tastesBefore, type HiddenSeries, type ReaderPast } from './replay-folds';
import { fillLibrary, libraryLists, volumesOf } from './replay-library';
import type { AudibleLookups, liveAudible } from './replay-lookups';
import { ownBooks, tasteTops, withoutItself, type OwnBook, type OwnMark, type TasteTop } from './replay-owned';
import type { SavedAnswers, SavedData } from './replay-saved';

export const WAYS = ['feel off', 'feel on', 'tastes from nothing', 'tastes from nothing with lately', 'tastes carried forward'] as const;
export type Way = (typeof WAYS)[number];

export interface WayBuild {
  way: Way;
  result: BuildResult;
  /** Every book that was scored, whether or not it became a pick. */
  candidates: DiscoverPick[];
  /** The groups a taste way picked by. Null when it had none and ranked as without them. */
  taste: TasteBuild | null;
  /** Each taste's own ranking, for the ways that pick by taste. */
  tops: TasteTop[];
}

interface Seen {
  taste: TasteBuild | null;
  candidates: DiscoverPick[] | null;
  tops: TasteTop[];
}

/** Vectors as saved, each read and unpacked once. Nothing is sent to a model for those that are missing. */
export class SavedVectors extends BookVectorsService {
  private readonly held = new Map<string, BookVectors | null>();

  constructor(answers: SavedAnswers, settings: TasteSettingsService) {
    super(answers as unknown as DiscoverStoreRepository, {} as never, settings);
  }

  override fill(books: VectorBook[]): Promise<VectorFill> {
    return Promise.resolve({ books: books.length, due: 0, saved: 0, refused: 0, failed: 0 });
  }

  override missing(): Promise<VectorBook[]> {
    return Promise.resolve([]);
  }

  override async load(books: VectorBook[]): Promise<Map<string, BookVectors>> {
    const unread = books.filter(({ work }) => !this.held.has(workKey(work)));
    const read = await super.load(unread);
    for (const { work } of unread) this.held.set(workKey(work), read.get(workKey(work)) ?? null);
    const found = new Map<string, BookVectors>();
    for (const { work } of books) {
      const vectors = this.held.get(workKey(work));
      if (vectors) found.set(workKey(work), vectors);
    }
    return found;
  }
}

/** Where a lookup that is not saved is asked for, and where its answer is kept. */
export interface Lookups {
  audible: ReturnType<typeof liveAudible>;
  cache: DiscoverCache;
}

/** Answers "not found" for whatever is not saved, and counts it. */
export function offlineAudible() {
  const missed = new Map<string, Set<string>>();
  const none = (kind: string, ...keys: string[]): Promise<never[]> => {
    missed.set(kind, new Set([...(missed.get(kind) ?? []), ...keys]));
    return Promise.resolve([]);
  };
  const client: AudibleLookups = {
    products: (asins, domain) => none('products', ...asins.map((asin) => `${domain}:${asin}`)),
    search: (title, author, domain) => none('search', `${domain}:${title}:${author}`),
    similar: (asin, domain) => none('similar', `${domain}:${asin}`),
    seriesBooks: (asin, domain) => none('series', `${domain}:${asin}`),
  };
  return { client, missed: () => Object.fromEntries([...missed].map(([kind, keys]) => [kind, keys.size])) };
}

/** As for a reader without a page yet, so a failure shows as a page ranked without tastes. */
const NO_PICKS = {
  getState: () => Promise.resolve(null),
  // The saved community lists were read under the web lists switch already, so none is left out here.
  get: () => Promise.resolve({ enabled: true }),
} as unknown as DiscoverStoreRepository;

/** Builds a reader's page each way from what is saved. */
export class ReplayWays {
  private readonly offline = offlineAudible();
  private readonly titles: DiscoverTitlesService;
  private readonly libraryOffline = offlineAudible();
  private readonly store: DiscoverStoreRepository;
  private readonly settings: TasteSettingsService;
  private readonly commonness: CommonnessService;
  private readonly names = new TasteNamesService({} as never, { serverChoice: () => Promise.resolve(null) } as never);
  private readonly vectors: SavedVectors;
  private readonly feel: FeelService;

  constructor(
    private readonly userId: number,
    private readonly saved: SavedData,
    private readonly lookups?: Lookups,
    private readonly reviews?: ReviewReader,
  ) {
    this.titles = new DiscoverTitlesService(lookups?.audible.client ?? this.offline.client, lookups?.cache ?? saved.answers);
    this.store = saved.answers as unknown as DiscoverStoreRepository;
    const chosen = new TasteSettingsService(this.store, {} as never);
    // As if switched on, so that the chosen model is used.
    this.settings = Object.assign(new TasteSettingsService(this.store, {} as never), {
      read: async () => ({ ...(await chosen.read()), enabled: true }),
    });
    this.vectors = new SavedVectors(saved.answers, this.settings);
    this.commonness = new CommonnessService(this.store, this.settings);
    this.feel = new FeelService(this.store, {} as never, {} as never, {} as never, {} as never, this.settings);
  }

  async hasMatchModel(): Promise<boolean> {
    return (await this.settings.matchModel()) !== null;
  }

  /** Lookups that were not saved: asked for now, or else counted as not found. */
  missed(): Record<string, number> {
    return this.lookups?.audible.asked() ?? this.offline.missed();
  }

  /** The library's lists, from the saved answers alone. `missed` counts the lookups that are not saved. */
  async fillLibrary(now: Date): Promise<{ units: number; made: number; missed: Record<string, number> }> {
    const { saved, lookups } = this;
    const titles = new DiscoverTitlesService(this.libraryOffline.client, lookups?.cache ?? saved.answers);
    return { ...(await fillLibrary(saved, titles, this.booksOf(saved.reader, now))), missed: this.libraryOffline.missed() };
  }

  /** The reader's own and dismissed books, for a page that may show them. Asks for nothing. */
  ownBooks(now: Date): Promise<OwnBook[]> {
    const titles = new DiscoverTitlesService(this.libraryOffline.client, this.saved.answers);
    return ownBooks(this.saved, titles, this.booksOf(this.saved.reader, now));
  }

  /** What judges books against a set of tastes. */
  measures() {
    return { feel: this.feel, vectors: this.vectors, commonness: this.commonness, tastes: this.tastesService(null) };
  }

  booksOf({ rows, liked, dismissed }: ReaderPast, now: Date): TasteBook[] {
    return tasteBooks(selectPool(rows, tasteLikes(liked, rows), now, dismissed, { includeReading: true, readerSignals: true }), rows);
  }

  async build(way: Way, reader: ReaderPast, now: Date, hidden: HiddenSeries | null, own?: OwnBook[]): Promise<WayBuild> {
    const { answers, config, lists, awards, tastes } = this.saved;
    const seen: Seen = { taste: null, candidates: null, tops: [] };
    const configured = { getConfig: () => Promise.resolve(config) };
    const goodreadsOn = () => Promise.resolve(config.goodreads.enabled);
    const carried = way !== 'tastes carried forward' ? null : hidden ? tastesBefore(tastes, reader) : tastes;
    const byTaste = way.startsWith('tastes');
    const useLately = way !== 'tastes from nothing';
    const builder = new DiscoverBuilderService(
      { readingRows: () => Promise.resolve(reader.rows) },
      this.titles,
      configured,
      { lookup: () => Promise.resolve(awards.mentions) },
      {
        current: () => Promise.resolve(lists.current),
        browse: () => Promise.resolve(lists.browse),
        webLists: () => Promise.resolve(lists.web),
        bookClubLists: () => Promise.resolve(lists.clubs),
      },
      { requests: () => Promise.resolve(reader.requests), dismissals: () => Promise.resolve([]) },
      new GoodreadsSimilarService(answers, undefined, goodreadsOn, true),
      {
        profiles: (works) => this.feel.profiles(works),
        ratings: (works) => this.feel.ratings(works),
        queue: () => Promise.resolve(0),
        rankingEnabled: () => Promise.resolve(way !== 'feel off'),
        matching: () => this.feel.matching(),
        switchedOff: () => Promise.resolve(false),
      },
      new GoodreadsReaderListsService(answers, undefined, goodreadsOn, true),
      {
        forAnchors: async (anchors) => {
          const found = await answers.getMany<{ books: ThreadBook[] }>('feel', 'threads', anchors.map(workKey));
          return new Map([...found].map(([key, { books }]) => [key, books]));
        },
      },
      new DiscoverOpinionsService({} as never, { enabled: false } as never, configured as never, this.store, {} as never, {} as never),
      undefined,
      undefined,
      this.tiers(hidden),
      undefined,
      undefined,
      undefined,
      undefined,
      byTaste ? watched(this.picksService(carried, hidden ? volumesOf(this.saved.library, reader) : this.saved.library), seen, own) : undefined,
    );
    const result = await builder
      .build(this.userId, reader.dismissed, undefined, now, reader.liked, useLately)
      .finally(() => this.lookups?.audible.check());
    const candidates = seen.candidates ?? (result.state === 'ready' ? result.picks : []);
    return { way, result, candidates, taste: seen.taste?.by ? seen.taste : null, tops: seen.tops };
  }

  private tastesService(saved: ReaderTastes | null): ReaderTastesService {
    const store = {
      find: () => Promise.resolve(saved),
      save: (_userId: number, built: StoredTastes, builtAt: Date): Promise<ReaderTastes> => Promise.resolve({ ...built, builtAt }),
    };
    return new ReaderTastesService(this.settings, this.feel, this.vectors, this.commonness, this.names, store as never, this.store, this.reviews);
  }

  private picksService(saved: ReaderTastes | null, volumes: LibraryVolume[]): TastePicksService {
    const { lists, awards } = this.saved;
    const listStore = {
      browse: () => Promise.resolve(lists.browse),
      forEvaluation: () => Promise.resolve(lists.community),
      goodreadsEnabled: () => Promise.resolve(true),
    } as never;
    const awardStore = { latestCatalog: () => Promise.resolve(awards.latest), historyCatalog: () => Promise.resolve(awards.identified) } as never;
    const candidates = new CandidateTitles(awardStore, listStore, this.store, this.feel);
    const mentions = { lookup: () => Promise.resolve(awards.mentions) } as never;
    return new TastePicksService(
      this.settings,
      this.tastesService(saved),
      this.feel,
      this.vectors,
      this.commonness,
      candidates,
      listStore,
      mentions,
      NO_PICKS,
      libraryLists(this.saved, this.titles, volumes),
    );
  }

  /** The library still holds the hidden series, which would keep it from being suggested. */
  private tiers(hidden: HiddenSeries | null): Pick<TierSuggestionsService, 'forReader'> | undefined {
    const { tiers } = this.saved;
    if (!tiers) return undefined;
    const owned = tiers.owned.filter(({ title, authors, seriesName }) => !hidden || !isHidden(hidden, { title: title ?? '', authors, seriesName }));
    const ownership = {
      candidates: (items: { authors: string[] }[], _libraries: number[], _filters: unknown, page: { after: number; size: number }) => {
        const authors = new Set(items.flatMap((item) => item.authors.map(authorToken)));
        const found = owned.filter((book) => book.bookId > page.after && book.authors.some((author) => authors.has(authorToken(author))));
        return Promise.resolve(found.slice(0, page.size));
      },
    };
    return new TierSuggestionsService(
      { stats: () => Promise.resolve(tiers.stats) } as never,
      ownership as never,
      { findAccessibleLibraryIds: () => Promise.resolve(tiers.libraryIds) },
      { findByIdWithPermissions: () => Promise.resolve(tiers.user) },
      { upstreamFilters: () => Promise.resolve(tiers.hidden) },
    );
  }
}

/** The builder's own steps, with what goes through them kept for the measures. */
function watched(
  picks: TastePicksService,
  seen: Seen,
  own?: OwnBook[],
): Pick<TastePicksService, 'begin' | 'seedPasses' | 'gather' | 'place' | 'finish' | 'reorderSaved'> {
  return {
    begin: async (...args) => {
      seen.taste = await picks.begin(...args);
      const by = seen.taste?.by;
      if (by && own) {
        // The build makes its judge anew once it knows the books just finished.
        let judge = withoutItself(by.judge, by);
        Object.defineProperty(by, 'judge', { get: () => judge, set: (made: TasteJudge) => (judge = withoutItself(made, by)) });
      }
      return seen.taste;
    },
    seedPasses: (...args) => picks.seedPasses(...args),
    gather: async (build, candidates, ...rest) => {
      const gathered = await picks.gather(build, own ? [...candidates, ...own.map(({ candidate }) => candidate)] : candidates, ...rest);
      if (!gathered) seen.taste = null;
      return gathered;
    },
    place: async (build, scored, input) => {
      const placed = await picks.place(build, scored, input);
      if (placed && build.by) {
        const marks = new Map<string, OwnMark>((own ?? []).map(({ candidate, mark }) => [workKey(candidate.title), mark]));
        seen.tops = tasteTops(build.by, scored, input.authorPenalty, marks);
      }
      if (placed) seen.candidates = scored;
      else seen.taste = null;
      return placed;
    },
    finish: () => Promise.resolve(),
    reorderSaved: (...args) => picks.reorderSaved(...args),
  };
}

/** Why a taste way left a book out that it had scored. */
export function notPlacedBecause({ taste }: WayBuild, pick: DiscoverPick): string {
  const by = taste?.by;
  if (!by) return 'no tastes to pick by';
  const judgement = by.evidence.get(pick.title)?.judgement;
  if (!judgement) return 'too little known of it to compare';
  if (by.judge.over(judgement) === null) return 'fits no taste';
  return isPoorlyReceived(pick) ? 'poorly received' : 'fits, but nothing else speaks for it';
}
